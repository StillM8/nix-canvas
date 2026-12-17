# NixCanvas

**A visual control plane for Nix and NixOS.** Inspection first, controlled authoring second.

[![CI](https://github.com/StillM8/nix-canvas/actions/workflows/ci.yml/badge.svg)](https://github.com/StillM8/nix-canvas/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

**Repository:** <https://github.com/StillM8/nix-canvas>

Built from the architecture in *A Visual Control Plane for Nix and NixOS* (the research
report in [`docs/research-report.md`](docs/research-report.md), also included as a PDF in
[`docs/research-report.pdf`](docs/research-report.pdf)).

This repository implements the report's **Gate 1** (a truthful inspector) and the core of
**Gate 2** (controlled editing): a source-preserving parser, a surgical edit engine, and a
plan → review → apply cycle bound to a content digest.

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

## What the interface looks like

The interface is built around one idea: **the number first, the detail second.**

- The **Machine view** opens with a strip of numbers — how many packages, modules, options,
  and how many of the options can be written. Each number is a link to the view with the
  detail. Below it, the graph is a *summary*: a few examples per branch with the real
  count on each.
- The **Options view** groups the options by subsystem, biggest group first, and shows
  each option's **value** — read in the background for the rows on screen. A list of
  names without values says nothing.
- The **graph nodes** carry a coloured bar by kind, so a graph with several kinds can
  be read at a glance. The colour *supplements* the label; it never replaces it.
- The **canvas** is a viewport: it pans, zooms, and the nodes can be dragged. Its
  height follows its content, so a small graph gets a small canvas.

Every view has a table as well as a graph, because the report requires "a table/tree
alternative to every graph" (§7.3).

## Why is this in my system?

The Store view has a **why** button on every path. It answers the question
that a package list cannot:

> Why is this package in my closure?

The answer is a CHAIN, drawn root first — the NixOS system at the top, the
dependency at the bottom, and everything that stands between them. A real one:

```
nixos-system-demo-machine.drv → jq-1.8.2.drv → stdenv-linux.drv
  → diffutils-3.12.drv → gnulib-float-h-tests-port-to-C23-PowerPC-GCC.patch
```

This is nix-tree's `w` modal, for the web. It reads the reference graph
with `nix-store --query --graph` — 30,438 edges for one NixOS system — and
walks it.

## Searching

The filter speaks MyNixOS's operator syntax, because a plain substring filter cannot
answer "the options whose name ENDS WITH this", and people want that constantly.

| Operator | Meaning |
|---|---|
| `^host` | the name starts with `host` |
| `.enable$` | the name ends with `enable` |
| `=hostName` | the name is exactly `hostName` |
| `~hnm` | a fuzzy match: the letters in order, with gaps |
| `!` before any of these | NOT that |
| a space | AND |
| `\|` | OR |
| `"quoted"` | a term that contains spaces |

The prefix and suffix operators apply to the **last segment** of a path, because an
option is named by its last segment — `^host` matches `networking.hostName`, and not
"a path that starts with host", which would never match anything.

What the filter is doing is written under it, because a result the user does not
understand is worse than no result at all.

## Running it

```bash
export PATH="$PWD/scripts/bin:$PATH"   # put the container-backed `nix` on PATH

npm install
npm run typecheck
npm test                               # 196 tests, against a real Nix

# Point it at YOUR project. The demo/ directory is a working one to try it on.
node packages/server/src/main.ts --root "$PWD/demo" --port 8477
# → http://127.0.0.1:8477
```

The `--root` is the project to inspect: a directory with a `flake.nix`. Point it at your
own configuration and it reads that. `demo/` is a small working NixOS configuration
included so you can try it without writing one first.

**The server needs no PATH setup.** It resolves the Nix itself, through the container
wrapper, the same way the adapter does — so it works whether or not
`scripts/bin` is on your PATH.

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
| Module import graph | Every module, with `key` / `file` / `imports` / `disabled` | `inspectModuleGraph()` |
| Package scopes | `system-packages` (134), `service-package` (935), `user-packages`, `home-manager`, `dev-environment` (4), `historical-generation`, `local-store` (4680), `current-generation` — each read separately | `readConfigScopes()` |
| Generations | Profile generations and their store paths | `inspectGenerations()` |
| Store closure | `nix path-info --json-format 2`, with base-name keys rejoined to full paths | `inspectClosure()` |
| "Why is this here?" | `nix why-depends --precise` with the referencing file and byte excerpt | `inspectWhyDepends()` |
| **Build graph** | The derivations of the system's toplevel, with inputs and outputs. The JSON format is detected, not assumed | `readToplevelGraph()` |
| **Network** | Declared interfaces, listeners (with their owning service) and firewall policies | `readNetworkView()` |
| **Storage** | Declared volumes and devices | `readStorageView()` |
| **Security** | The declared identities, the privilege grants, and the secret **references** — never their values | `readSecurityView()` |
| **Change/history** | Source history from git, the working tree status, and the rollout state from the job journal | `readGitHistory()`, `readWorkingTree()` |
| **Fleet** | The machines the flake declares, with their roles and tags. No fleet tool required | `readFleetView()` |
| **Runtime observation** | The host's systemd units, with a timestamp, freshness and scope. The count depends on the host | `observeUnits()` |
| **Source-preserving parser** | Exact source spans for every assignment; managed vs source-owned classification | `parseNixFile()` |
| **Surgical edit engine** | Replaces one value span; every other byte survives. Refuses stale edits and source-owned regions | `applyEdit()` |
| **Plan → review → apply** | A plan carries a digest; applying is authorised by the digest and cannot be replayed | `planner.ts` |
| Durable job journal | SQLite-backed, survives restart, interrupted jobs become `unknown` (not "failed") | `JobJournal` |
| Web UI | 6 views, canvas **and** table for every view, keyboard-navigable nodes, text relationships list, change review | verified in headless Chromium |

### The UI

```
node packages/server/src/main.ts --root "$PWD/fixtures" --port 8477
# → http://127.0.0.1:8477
```

The canvas is an interactive graph, not a picture of one — the way n8n's editor canvas
and Railway's service map are. You can pan it, zoom it, **drag the nodes around**, and
there is a minimap and a fit-to-view button in the corner. A node you move stays where
you put it, because the layout is saved in your XDG state directory — outside the
evaluated project, so rearranging the graph cannot change what the system builds
(report §5.1, B-33).

Thirteen views — **Machine**, **Fleet**, **Packages**, **Modules**, **Options**, **Store**,
**Network**, **Storage**, **Security**, **Build**, **Runtime**, **Generations**, **Change**
— each with a canvas *and* a table, because the report requires "a table/tree alternative
to every graph" (§7.3).

That covers all eleven view families the report's §7.1 table lists, plus **Store** and
**Generations**, which the report folds into its Packages row. Selecting a node opens an inspector with
the effective value, the type, the default, the definitions attributed to real files, and
a plain-text relationships list — the accessible equivalent of the canvas (§7.2).

### Editing

The Options view has an edit button on every editable option — strings, integers,
booleans, and **lists of integers**. The editor is a real form, not a prompt: it
shows the current value, validates the input, and offers a *Preview change* button.
An edit never writes directly:

1. The client asks the server for the file's current hash.
2. It requests a **plan** — a diff, the new content, and a digest.
3. The user reviews the diff in the change-review panel.
4. Applying quotes the **digest**, so an approval granted for one change cannot be
   spent on another.

Before anything is written, every file is revalidated against the plan's hashes. If
another editor, CLI, or agent changed the source in the meantime, the whole apply is
refused — not half of it. A spent plan cannot be replayed.

The managed subset is small and stated: literal scalars, literal lists, and attribute
paths as segments. Anything else — a `with`, a `let`, a lambda, a string with an
interpolation — is **source-owned**: it is shown, it is preserved byte for byte, and it
refuses structural editing rather than being flattened to its evaluated value.

---

## What does **not** work yet

These are deliberately absent, and each one says so in the UI rather than implying
more than it can deliver:

- **Nothing is activated.** The deployment machinery exists — the plan, the digest
  binding, the lease, the revalidation, the privileged boundary — and the adapter builds
  the target and computes the closure difference. But there is no activation: the steps
  that need a real machine report that they have none, and the run stops there. There
  is no `nixos-rebuild` anywhere in the code.
- **No secrets are provisioned.** Secret *references* are read, and their values are
  never read. There is no backend, no rotation, and no migration.
- **No fleet deployment.** The fleet is *read* from the flake's own outputs — the
  machines, their roles and their tags — but nothing is applied to another machine.
- **Submodules are not edited.** A submodule's options have their own declarations, so
  editing the parent would flatten them. Such an option is listed with the reason.
- **Module graph loses the source file for inline modules.** Nix reports them as
  `<unknown-file>` with an anonymous key (`:anon-2148`). The report predicts this
  (§4.2). Option *definitions* still carry the real file, which is where attribution
  actually matters.
- **`readOnly` is always false.** It does not exist on an evaluated option — it only
  appears in the generated option-documentation JSON. The report (§8.1) warns that
  documentation JSON is not a runtime schema; we do not guess.
- **The store's counts grow.** The numbers in this README are a snapshot of one
  machine's store, and a store grows.

---

## Is it production ready?

**No.** It is a truthful inspector with a working editor — it runs against a real Nix
and is tested against one, it can read every option the project declares, and it can
plan and apply a source-preserving edit. But it does not activate anything, and it is
not ready to be relied on to manage a real machine.

### What "production ready" would require, and where it stands

| Requirement | Status |
|---|---|
| Reads a real Nix correctly | ✅ Verified against Nix 2.35.6, nixpkgs `nixos-26.11` |
| Never renders absence as presence | ✅ Enforced by the `Outcome<T>` type; no bare booleans in the API |
| Inspection never builds | ✅ Asserted by a test that diffs the store's built outputs — and a negative control proves the test can detect a real build |
| Survives concurrent use | ✅ Requests are coalesced and cached (20 parallel identical requests: 1.85s, not 72s) |
| Survives a controller restart | ✅ SQLite journal; interrupted jobs become `unknown`, not "failed" |
| Edits configuration | ✅ A source-preserving parser, a surgical edit engine, and a digest-bound plan → review → apply cycle. The option list is **derived from the project** — 8800 of its 12936 options are writable, and the other 4136 are listed with the reason |
| **Source preservation** | ✅ An edit replaces one value span; every other byte survives. A round trip restores the file exactly |
| **The managed subset** | ✅ Published: literal scalars, literal lists and attribute sets. A submodule, a function, a path and a package are refused **with the reason**, never flattened to their evaluated value |
| **Type-directed forms** | ✅ The editor's form follows the option's **declared type**: a boolean gets a switch, a port list gets one port per row, and the type is shown next to the field |
| **Stale edits refused** | ✅ The plan's file hashes are revalidated before anything is written |
| **Authentication** | ✅ A per-run token on every request, an origin check against cross-origin pages, and owner-only token file permissions |
| **Fleet** | ⚠️ The fleet is READ from the flake's own outputs — machines, roles and tags. **No deployment to a fleet**: nothing is applied to another machine. |
| **Secrets** | ⚠️ Secret REFERENCES are read and their values are never read. **No secret backend**: nothing is provisioned or rotated. |
| **Package scopes** | ✅ **All 11 of the report's §6.1**, each read separately, each saying where an edit to it belongs |
| **Build graph** | ✅ The derivations of the toplevel, with inputs and outputs |
| **Runtime freshness** | ✅ The host's systemd is observed, with a timestamp, freshness and scope. **No health probe is run, so no health is claimed.** |
| **Declared vs observed** | ✅ The network, storage and security views say plainly what they cannot tell |
| **Layout independence** | ✅ The layout lives in the XDG state directory, outside the evaluated project. Moving a node does not change the derivation |
| **The report's view families** | ✅ All eleven of §7.1 are implemented, plus Store and Generations |
| **CI** | ✅ Two jobs, green on every push |
| **Version control** | ✅ Git, on GitHub |
| **Licence** | ✅ MIT |
| **Lint / format** | ✅ Prettier, with the check in CI |
| **Performance** | ✅ The report's §18.3 fixtures are built and measured by `npm run benchmark`. The numbers describe one machine, not a promise |

### The honest summary

This is the report's **Gate 1** in full, plus the core of **Gate 2**.

Gate 1 asks for "all selected package/profile/closure scopes; module/option inspection;
source links; generations; truthful runtime freshness". The inspector does the module and
option inspection, the generations, the source attribution, the truthful-outcome
discipline, all eleven package scopes of §6.1 — each read separately, each saying
where an edit to it belongs — and runtime freshness: the host's systemd is observed with
a timestamp, a freshness and a scope, and **no health claim is ever made**, because no
health probe is run.

Gate 2 asks for controlled editing with revision revalidation. The machinery is there and
tested: a real parser with exact source spans, an edit engine that touches one value and
nothing else, stale-edit refusal, and a digest-bound plan → review → apply cycle. The
option list is derived from the project, and the writable subset is published rather
than implied.

An edit changes a source file. Nothing rebuilds or activates it: the deployment
machinery stops at the activation, and says why.

The deployment machinery follows the report's shape (§9.2, §10.2): a plan is a
structured, digest-bound DESCRIPTION; the executor is a separate component that holds
the privilege; every mutating step is preceded by a revalidation of the source, the
target and the deployment lease; and no user string ever reaches a command line,
because the commands are argument arrays.

The ADAPTER does the unprivileged work: it evaluates, builds the toplevel explicitly
(not with `nix flake check`, which "builds the checks outputs" rather than the machine
configuration), and computes the closure difference. What it does **not** do is
activate: the steps that need a real machine — validating against it, testing on it,
pinning its recovery closure, staging its secrets, copying closures to it — report
that they have no target, and the run stops at the activation with that reason.

The dry run is opt-in, because a dry activation runs activation snippets that declare
support for dry mode, and the report says that "is not an isolation guarantee for
untrusted code". Its result is reported as evidence about the plan, never as a
success.

Gate 3 — a real connection, with credentials, private routing and readiness — has not
been started. It is the highest-risk piece of the report and it should not be rushed.

The safe way to use it today is on a **throwaway NixOS VM**: it will edit a
configuration file, and you decide whether to run `nixos-rebuild` yourself.

---

## What it would take to reach "production ready"

Roughly in order of risk:

1. **A deployment adapter** behind the report's privilege separation, with the
   plan-digest binding, the deployment lease, and the target-side watchdog. This is the
   highest-risk work in the project and should not be rushed.
2. **Authentication**, before the server is ever bound to anything but loopback.
3. **The remaining package scopes** and a **runtime observer** with honest freshness
   timestamps — the report is explicit that "no observation must never be rendered as
   healthy".
4. **The remaining view families**, which need the runtime observer to be meaningful.
5. **Lint, format, and the report's §18.3 performance fixtures.**
6. **Editing beyond scalar options**: lists, attribute sets, and submodule members all
   need their own managed-syntax rules before they can be edited structurally.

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

## Performance

The report's §18.3 says: *"Before publishing performance promises, benchmark
representative fixtures."* All eight named fixtures are built and measured:

```bash
npm run benchmark
```

| Fixture | What it exercises |
|---|---|
| minimal host | the smallest realistic configuration |
| desktop with Home Manager | the Home Manager module class, user scopes |
| service-heavy host | many services, each with its own package |
| multi-host project | a fleet: three machines with roles and tags |
| large store with many roots | a big realised store |
| deep module imports and custom option types | an eight-deep import chain, a custom option type |
| expensive evaluation or IFD | a large structure built by evaluation alone |
| offline with pre-populated caches | the same host with a warm store |

The harness measures time to first useful view, complete inventory, and incremental
evaluation. A fixture that could not be measured says so rather than being skipped
quietly.

## Building and CI

The project runs from source with no build step, because Node executes TypeScript
natively. There is nevertheless a real build, for two reasons the typecheck cannot
cover:

- `tsc --noEmit` never resolves the **emitted** import specifiers, so a broken
  import rewrite passes the typecheck and fails at runtime.
- The build produces the distributable: plain JavaScript with type declarations.

```bash
npm run build            # compile to dist/, with declarations and source maps
npm run verify:build     # START the built server and check it actually works
```

The verification starts the built server and checks that it serves the page,
evaluates Nix, and still refuses a request with no token. That is the check that
catches a broken build; compiling alone proves nothing.

CI runs five jobs on every push:

| Job | What it does |
|---|---|
| **Typecheck** | types and formatting, on plain Ubuntu |
| **Build** | compiles, then verifies the built server works — on plain Ubuntu, so everything except the evaluation |
| **Test (Nix 2.35.6)** | the suite against a real Nix, plus the build verified with the evaluation included |
| **Benchmark (§18.3)** | the report's performance fixtures, measured |
| **Release** | publishes a GitHub release when the version in `package.json` changes |

The release job compares the *tag*, not the bare version: the tag carries a `v`, so
comparing `0.1.0` against `v0.1.0` would never match, and every push would try to
publish. The tags are fetched first, because a shallow clone has none.

The Nix jobs check out with plain git rather than `actions/checkout`, because the
`nixos/nix` image is a pure Nix store with no `/lib`, no distribution and no Node —
so no JavaScript-based action can run inside it.

## Test suite

```bash
npm test                  # everything (39 tests)
npm run test:unit         # pure helpers, no Nix needed
npm run test:integration  # against a real Nix in the container
npm run test:server       # HTTP API + job journal
```

The integration and safety tests exercise the **real evaluator** — they are the evidence
that the adapter works against Nix, not against a mock.
