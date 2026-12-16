---
title: "A Visual Control Plane for Nix and NixOS"
subtitle: "Research, architecture, capability boundaries, and engineering acceptance criteria"
author: "Prepared for Muhammad Bin Asim"
date: "15 December 2026"
lang: en-GB
---

# Executive decision

**The project is feasible as a visual editor and explorer of native Nix systems, with explicit integration contracts for meaningful connections. It is not feasible as an automatic, lossless translator of every arbitrary Nix program into a simple wiring diagram.**

The recommended product has two complementary capabilities:

1. **Broad inspection:** expose the configuration, modules, packages, build inputs, realised store closures, generations, and authorised runtime observations of an existing system. Show incomplete information explicitly.
2. **Controlled visual authoring:** edit native Nix declarations through forms, a canvas, and reusable components. Let the real Nix evaluator decide what those declarations mean. Complex handwritten code remains a first-class source-owned component.

Every package in a selected, accessible Nix scope should be individually discoverable. The default view may aggregate packages, but expansion, search, a complete table, and dependency-path navigation must always exist. The product must distinguish a package from a derivation, a store output, a service, and an external application installation.

The central architectural decisions are:

- Native Nix files own configuration semantics. The running application's database does not.
- Canvas layouts are independent of configuration.
- Nix evaluates merges, conditions, types, derivations, and assertions; the application does not recreate those rules.
- Every connection has a declared meaning, implementation, compatibility rules, and observable evidence.
- Existing code is preserved unless a specific, reviewable transformation is supported.
- Build success, activation success, service health, and data compatibility are separate outcomes.
- Clan is an optional fleet adapter. Single-machine operation must work without it.
- Exported projects remain usable with ordinary Nix tooling, documented secret provisioning, and the pinned Nix libraries they depend on.
- Unsupported operations have a defined result: preserve, explain, and refuse unsafe mutation. Unknown must never become an implicit success.

**How to interpret “no loose ends.”** No honest research report can enumerate every future module, hardware fault, arbitrary program, or undiscovered bug. The achievable contract is that every known class has an owner, failure policy, recovery path, and acceptance test; unfamiliar cases are contained and reported. This report specifies those behaviours and identifies the experiments required before claiming implementation support.

This is a research and design report, not a tested implementation. No Nix evaluator was available in the research environment. Example schemas and product APIs are proposals, not existing NixOS or Clan options. Operational commands are documented primitives to wrap and test against a supported version, not commands executed on the user's system.

# 1. Research scope and current baseline

The study covers the Nix language, Nix evaluation, Nixpkgs, the module system, NixOS configuration and activation, package identity and discovery, user environments, build and runtime graphs, fleet management, secrets, storage, installation, sharing, security, and interaction design.

Primary sources were prioritised: Nix and NixOS manuals, upstream source, project documentation, and systemd documentation. Statements about existing behaviour are referenced; architecture and acceptance criteria are recommendations.

As of this research date, NixOS 26.11 is released. Its announcement dates the release to 3 December 2026, and its release notes identify Nix 2.35 as the included version. Some current Nix reference pages document 2.36. These are distinct compatibility targets, not interchangeable specifications. The 26.05 release approaches its announced end of support at the end of December 2026. [S01] [S02]

**Proposed initial support target:** a precisely pinned NixOS 26.11/Nixpkgs revision with its tested Nix version, first on x86_64-linux, followed by aarch64-linux after the same gates pass. Reading another version should be possible where capabilities permit; writing and deploying should require a declared compatibility profile.

Do not choose a version from a website label alone. Record the actual evaluator version, experimental features, Nixpkgs revision, architecture, module-library revisions, adapter versions, and project schema. If using a Nix fork, test and identify it separately rather than assuming protocol and CLI compatibility.

The report does not assert that nobody has built similar tools. Existing products demonstrate many of the components. The opportunity is their careful integration into one understandable, inspectable, extensible system.

# 2. What must be preserved from Nix

| Property | Product requirement | Qualification |
|---|---|---|
| Declarative intent | Save configuration as native Nix declarations | Operational actions such as restarting a service remain explicit operations |
| Reproducible evaluation | Pin source inputs and evaluator assumptions | Impure inputs and ambient channels must be identified |
| Repeatable builds | Use derivations, native builders, and caches | Pinning alone does not prove bit-for-bit reproducibility |
| Composition | Reuse ordinary modules, packages, overlays, and functions | Do not substitute a second merge engine |
| Isolation of package variants | Preserve full package and output identities | Same name and version can still represent different builds |
| Generations | Retain native system and user profiles | A generation does not contain every mutable application datum |
| Rollback | Keep reachable previous configurations and recovery tooling | Application data, external APIs, secrets, and boot failures need separate treatment |
| Inspectability | Link visual objects to source and evaluated evidence | Partial provenance must be marked as partial |
| Portability | Export a buildable repository and required Nix libraries | Hardware binding and secret delivery remain explicit inputs |
| Independence | Managed services keep running without the canvas server | A local recovery mechanism may still be needed during deployment |

Nix has strong foundations for reproducibility, but the NixOS reproducible-builds project explicitly notes that sandboxing and deterministic dependency references do not eliminate timestamps and other build nondeterminism. The UI should distinguish pinned evaluation, successful reconstruction, and verified bit-level reproducibility. [S03]

A lock file is not an availability guarantee. A source server can disappear, a proprietary download can become unavailable, or a binary cache can remove an object. Long-term recovery requires source/input archival and retained closures as well as configuration history.

# 3. The actual anatomy of Nix

## 3.1 Nix is a language; NixOS is one application of it

The Nix language is lazy, functional, dynamically typed, and designed to express values and derivations. Functions, recursive attribute sets, conditionals, and generated attribute names mean that a file is not just a list of settings. NixOS option types are an additional module-system facility implemented using Nix. [S04]

The product must keep these concepts distinct:

| Concept | Meaning | Suggested visual object |
|---|---|---|
| Source expression | A Nix program or fragment | Source panel or expression component |
| Module | A contributor to declarations, definitions, and imports | Composition component |
| Option declaration | Type, documentation, default, and associated metadata | Property schema |
| Option definition | A contribution to an option value | Editable assignment with provenance |
| Effective configuration | Result of module evaluation | Read-only effective-state inspector |
| Package expression | A value or function that produces a package | Catalogue item or custom recipe |
| Derivation | Build specification | Build-graph node |
| Store output | An immutable realised object | Store-graph node |
| Profile/generation | A selected set of store references | Environment or history view |
| System service | Runtime unit and application behaviour | Service view |
| External resource | Cloud object, remote database, domain, device | Adapter-backed or reference-only resource |

Installing a package does not imply enabling a service. Importing a module does not imply that a corresponding service is running. A package has no standard database “output socket” merely because it implements a database.

## 3.2 Language features and their visual treatment

| Language feature | Required handling |
|---|---|
| Strings, integers, floats, booleans | Typed editors; preserve actual type |
| Null | A distinct value, separate from unset |
| Lists | Ordered editor; show the effective merged list separately |
| Attribute sets | Structured tree; preserve arbitrary attribute names |
| Paths | Source-aware path picker; distinguish build-time source from runtime filesystem path |
| Functions and lambdas | Source-owned expression, or a declared component interface |
| Let bindings and recursion | Source/expression view; never assume an acyclic configuration graph |
| Conditional expressions | Evaluated result plus authored condition where available |
| Nix-language import | Source/evaluation dependency view where evidence exists |
| Module-system imports | Native composition graph in the actual module evaluation context |
| String interpolation/context | Preserve Nix references, not only rendered strings |
| Assertions and throws | Structured failed evaluation, tied to the relevant source |
| Fetchers and filesystem access | Pinned inputs and evaluator policy |
| Import from derivation | Separate, explicitly permitted evaluation capability |
| Custom coercion and opaque values | Preserve source; do not force into JSON |

A complete syntax visualiser could represent every language construct as a block or syntax tree. That is a separate developer tool. It does not automatically reveal the operational meaning of an arbitrary function or turn it into an understandable database, storage, or network connector.

**Boundary:** full source inclusion is achievable; universal semantic understanding is not. An opaque module can remain visible, imported, evaluated, and usable without pretending its internals have been safely converted into simple controls.

## 3.3 Laziness changes the extraction strategy

Evaluating one option can succeed while another option fails. Exporting the entire configuration to JSON is not a universal inspection method: function values are not JSON values, paths and derivations have special conversion behaviour, and some values are expensive or recursive. Nix strings may carry dependency context beyond their visible characters. [S05] [S06]

Use bounded queries over selected projections. Examples include option documentation, a specific effective value, explicit system packages, declared systemd units, or the target system derivation. Return one of:

- Known value.
- Unset value.
- Redacted value.
- Unsupported representation.
- Evaluation error.
- Timed out or cancelled.
- Last-known value from a named older revision.

Nix's tryEval is shallow and does not catch all error categories. It must not be treated as a process sandbox or a universal error-catching mechanism. The controller needs separate evaluator processes, resource limits, cancellation, and structured failure capture. [S05]

## 3.4 Import from derivation and impurity

Import from derivation can require a build while evaluation is in progress. This prevents a clean “complete plan before any build” workflow unless IFD is disabled or explicitly supported. Nix documents an option to prohibit it. [S07]

For an untrusted or newly imported project, default to isolated, bounded evaluation with IFD disabled. If the project requires IFD, show the dependency and offer a separately authorised evaluation mode with a dedicated builder. Do not silently turn an inspection request into unrestricted execution.

Pure evaluation and build sandboxing are different boundaries. Neither replaces operating-system isolation, credential separation, resource budgets, or review of code that will eventually execute with system privileges.

# 4. NixOS composition is not a stack of overriding paint layers

## 4.1 Two meanings of “layer”

The product should use two independent concepts:

1. **View layers:** networking, packages, storage, services, security, build dependencies, and history. Switching visibility changes only the display.
2. **Configuration components:** reusable modules, profiles, and stacks that contribute definitions through Nix.

Moving a visual layer above another must not silently change Nix merge precedence. The configuration meaning of a change must be explicit and reviewable.

Nix module definitions merge according to option types and priorities. Ordinary definitions, defaults, forced definitions, and list ordering are different mechanisms. A list order adjustment is not the same thing as overriding competing values. [S08]

The inspector should show:

- Authored value and its owner.
- Effective value.
- Default, if known.
- Contributing source locations, where available.
- Whether an authored value was overridden.
- The relevant merge policy.
- Any incomplete provenance.
- Which edits the current user may make.

For a conflicting scalar, report the conflict. For a list, show contributions and final order. Do not automatically insert mkForce to make an error disappear.

## 4.2 Native introspection is useful but has limits

Current Nixpkgs documentation describes evalModules results including an import graph with module keys, file labels, imports, and disabled status. That supports a valuable composition view. It does not provide a general graph of all value dependencies, runtime calls, or security consequences. [S09]

The module implementation exposes definitions and source information useful for inspection, but fields such as definitionsWithLocations are not a guaranteed complete record of all discarded alternatives or conditional histories. Build a versioned adapter around the metadata actually available. Preserve source as the ultimate reference. [S10]

A source file may be an error-reporting label rather than a unique real file. An inline module may not have a useful independent path. Module identity, source location, and visual component identity therefore need separate fields.

## 4.3 Imports, arguments, and submodules

Imports are resolved in a context where specialArgs are available, while some configuration-derived arguments are not. Different module applications also have different classes and namespaces. A NixOS module, a Home Manager module, and a flake-parts module are not interchangeable simply because all use Nix. [S09]

Adapters must therefore preserve:

- Module application/class.
- Evaluation arguments and package set.
- Disabled modules and import deduplication semantics.
- Submodule instance paths.
- Named instance keys.
- User and machine scopes.
- Specialisations and other alternate configurations.

An imported module that is not disabled should be labelled “included,” not automatically “active service.” Many modules contribute declarations even when a related service is disabled.

## 4.4 Emerging native Modular Services

NixOS also has an emerging Modular Services interface, introduced in 25.11 and explicitly documented as under development. Named instances use `system.services.<name>` and combine generic service options with a systemd implementation. Package-provided service modules can be reused where a package supplies them; this is not a property of every package. Nested services express ownership and do not automatically imply startup order, networking or permissions. User-service support remains incomplete in the documented interface. [S56]

The upstream contributor guidance cautions against treating this as an agreed replacement for all conventional modules. It requires VM tests and maintainer metadata. A service exported through `passthru.services` must bind its default package to `finalAttrs.finalPackage`, so overriding a package does not leave its service using the old package. [S55]

**Design implication:** add a versioned adapter that reuses native service modules where the project's pinned revision and concrete service have passed compatibility tests. Keep conventional `services.*` modules, direct systemd units, and Clan services supported alongside them. Never automatically migrate an existing service merely because a newer representation exists.

This can keep the proposed composition library smaller: reuse native process and configuration options, and concentrate custom metadata on discoverability, connection contracts, ownership and lifecycle. Native service composition still needs explicit application-level contracts for credentials, data compatibility, migrations and cross-machine relationships.

Inspect effective systemd units after host integration rather than treating a deferred abstract service module as a finished unit. Before enabling edits, test package overrides, two instances, nested composition, reload versus restart, coexistence with conventional units, and data retention on removal. These are proposed gates; no such tests were run in this research.

# 5. One native source of truth, with explicit ownership

## 5.1 Recommended choice

**Use native typed Nix declarations for managed intent, consumed by a small, public, pinned Nix composition library.**

A proposed project and editor-state layout is:

| Path | Ownership and purpose |
|---|---|
| flake.nix and flake.lock | Native entry point and pinned inputs, if flakes are used |
| configuration.nix | Existing conventional entry point where applicable |
| hosts/home/configuration.nix | Handwritten host configuration |
| hosts/home/hardware-configuration.nix | Machine-specific hardware binding |
| canvas/intent.nix | Managed semantic declarations in a documented subset of Nix |
| modules/ | Handwritten reusable NixOS modules |
| components/ | Component metadata and native Nix implementations |
| tests/ | Evaluation and integration tests |
| External UI state directory / layout.json | Positions, collapsed groups, colours, and saved views; outside the evaluated project |
| External UI state directory / ownership.json | File hashes, stable IDs, and editor ownership metadata; outside the evaluated project |

The Nix library consumes canvas/intent.nix and returns ordinary modules. A standard Nix build can evaluate those modules without the web interface or controller running.

The UI's internal graph is a projection and editing model. It is not a second authoritative configuration database. Persisted runtime observations and job receipts are separate records of what happened. Ownership metadata controls safe editing only: missing or corrupt metadata triggers conservative inspection/adaptation and does not change native build semantics.

By default, keep presentation and editor metadata under the user's XDG state directory, keyed by project identity, or in separate shared storage that is not an input to the Nix project. Merely ignoring a layout file in the composition library is insufficient: a package using `src = self` or revision-dependent configuration can incorporate unrelated repository changes. If a user deliberately stores UI metadata in the evaluated source, either prove source/revision isolation for that project or report that layout independence is unavailable. Do not exclude an actual evaluation input from cache keys. The default separate-storage design must pass an unchanged-derivation check for layout-only edits.

Generated flattened Nix is an optional export, not another independently editable source of truth. If a user takes ownership of an exported fragment, detach it from visual regeneration and treat it as source-owned.

## 5.2 Why this is preferable to hidden JSON configuration

A JSON graph that generates Nix can also work, but then the graph owns the generated region and arbitrary edits to generated Nix cannot be promised to round-trip. This report chooses native declarations to keep the user's build and source inspection close to normal Nix workflows.

A composition library is an ordinary Nix dependency, like any other reusable module library. Keep its source public, pin it, document it, and permit vendoring. “No controller dependency” does not mean “no Nix library dependencies.”

## 5.3 Existing projects and code preservation

Adoption must begin in observation mode:

1. Identify the actual project entry point and target host.
2. Record source hashes, pins, architecture, running generation, and existing managers.
3. Evaluate and build the unchanged project where supported.
4. Add a minimal managed import in an isolated change.
5. Prefer identical target derivations under identical evaluation inputs. If adoption necessarily changes embedded revision/source metadata, enumerate those expected differences and compare the substantive effective configuration and closure. Any unexplained behavioural difference blocks adoption; do not use a broad metadata-ignore filter.
6. Offer selective adoption of simple literal settings.
7. Keep complex expressions and third-party modules intact.

Never assume the project lives in /etc/nixos. Never replace a hand-maintained repository with a template. Do not infer source ownership from filenames alone.

A literal package list may support direct adoption. A computed list derived from functions or machine roles should remain source-owned unless a transformation has been explicitly implemented and verified.

## 5.4 Concurrent editing

Every semantic edit carries the repository revision and relevant file hashes it was based on. Before commit or deployment, revalidate them. If another editor, CLI, or agent changes the source, the pending edit becomes stale.

Safe visual position changes may merge freely. Changes to ports, secrets, instance names, disks, or package sources require semantic conflict checks. Do not resolve these using an automatic last-writer-wins policy.

The product should support both a single local user and multiple administrators without changing its configuration model. The database stores durable job history, permissions, leases, and cached observations; Git and native files hold desired configuration.

# 6. Every package visible: define the scope precisely

## 6.1 There is no single universal “installed packages” list

The package browser needs separate scopes:

| Scope | What it includes | Where an edit belongs |
|---|---|---|
| Explicit system packages | Requested environment packages | Owning NixOS module |
| Service package selections | Packages selected by enabled services | Service/package option |
| Per-user NixOS packages | Packages assigned through user configuration | User module scope |
| Home Manager packages | User environment and program modules | Home Manager configuration |
| Imperative profiles | Packages installed through profile commands | That profile, or an explicit adoption workflow |
| Development environments | Declared shell inputs and realised environments | devShell or project configuration |
| Current system closure | All reachable store outputs for the selected generation | Their originating configuration or recipe |
| Build closure | Derivations and input objects needed to build the target | Package recipe or build configuration |
| Historical generations | Objects retained by older profiles | Generation retention policy |
| Whole local store | All store objects present, including unrooted objects | Store maintenance and GC |
| External installations | OCI images, Flatpaks, language-managed packages, downloaded plugins | Their own manager or an explicit migration |

Profiles have different formats and locations depending on tooling and user configuration. Modern profile information can preserve source provenance; profile history describes top-level changes and is not the complete dependency closure. [S11] [S12] [S13]

“Visible” means searchable, individually selectable, and navigable in a complete table or graph expansion. It does not mean drawing every store object simultaneously.

## 6.2 Identity model

Use at least four linked identities:

- **Intent identity:** component ID, package request, owning option, input reference, attribute path.
- **Build identity:** derivation path, output name, build/host/target platforms, package-set/overlay fingerprint, and evaluated variant.
- **Store identity:** exact store path and available integrity/provenance information, with store URI/origin recorded for presence and other observations.
- **Use identity:** machine, user, profile, generation, service, or development environment.

Names and versions are display metadata, not primary keys. A package may have several outputs. One human package may appear in several variants, and some store objects are generated configuration or source files rather than packages. The deriver may be unknown or absent locally. Preserve that uncertainty. [S14] [S15]

Do not guess an attribute path by splitting a store filename. Overlays, aliases, custom derivations, and binary-only distribution make that unreliable.

## 6.3 Useful package interactions

Selecting an item should answer:

- Why is it present in this scope?
- Who requested it?
- Which machines, users, and services refer to it?
- Is it explicit, transitive, historical, staged, or unrooted?
- What version and variant is this?
- What would change if it were removed or replaced?
- Is the relevant source available?
- Is it build-only or in the realised reference closure?
- How much unique and shared closure data does it account for?
- Which generation or GC root keeps it alive?

Nix exposes store reference graphs and derivation graphs. The why-depends command can explain a reference path, including the referencing file fragments where available. These are store dependency relationships, not application-level network calls. [S15] [S16] [S17]

Removing a dependency is not a free-standing graph deletion. If an application requires it, the user must change the application, its package recipe, or the owning configuration. Garbage collection must respect all remaining roots. A removal preview predicts the evaluated configuration/closure changes within its scope; it cannot infer every runtime plugin, bundled library, or dynamic application effect.

Closure NAR sizes are not exact physical disk reclamation estimates: shared objects, deduplication, compression, other roots, and ongoing processes affect the result. The UI should label estimates and distinguish exclusive from shared reachability.

## 6.4 Catalogue coverage

Index the package attributes available from the pinned inputs for the selected platform. Overlay and custom-package information should be added where evaluation provides it.

Do not promise to enumerate every possible package value that an arbitrary Nix function could construct. Custom package builders can produce unbounded variants. They remain accessible through source and declared component interfaces.

A package outside Nix must not disappear from a claim of “whole-system visibility.” Show the detected external manager and the exact discovery coverage, with unavailable scopes explicitly marked.

# 7. The visual model

## 7.1 Separate graph families

| View | Nodes and edges | Authoritative evidence |
|---|---|---|
| Fleet | Machines, sites, roles, connections | Native inventory and host observations |
| Machine | Services, profiles, storage, users | Evaluated host configuration |
| Packages | Requests, outputs, generations | Nix evaluation, profiles, store |
| Build | Derivations, inputs, outputs, caches | Nix derivation and build data |
| Modules | Imports, disabled modules, source contributors | Module evaluation and source |
| Options | Definitions, defaults, effective values | Pinned option metadata and evaluation |
| Network | Interfaces, namespaces, routes, listeners, policies | Declared configuration plus observations |
| Storage | Devices, volumes, mounts, data owners, backups | Storage configuration and device identity |
| Security | Identities, grants, secret references, exposure | Declared policy and authorised inspection |
| Runtime | Units, health, resource usage, freshness | Host telemetry |
| Change/history | Source diff, closure diff, rollout state | Git, plans, generations, receipts |

A single node can appear in multiple views without creating several independent copies of the resource. Views share stable identities and keep their own layouts.

## 7.2 Your line styles

Retain the original idea, with accessible labels:

| Visual treatment | Meaning |
|---|---|
| Dotted line | Network membership or connectivity relationship |
| Double line | Package/profile composition relationship |
| Directed solid line | Typed service binding |
| Thick line | Storage attachment or data relationship |
| Containment | Runs on, belongs to, or is grouped under |
| Labelled dependency arrow | A specific dependency kind, never a generic implication |

Colour and pattern supplement text. A selected connection should state its exact type, direction, owner, evidence, configuration consequences, and observed status. Visual grouping and coordinate movement never change host assignment. A deliberate cross-host move proposes a semantic placement change and receives a full change plan.

Uncertainty is a status badge, not a reuse of the same dotted pattern that already means networking. A screen reader and keyboard user must have an equivalent relationships list.

## 7.3 Interaction requirements

Provide:

- Fleet overview, machine drill-down, component inspector, and source.
- Search across nodes, options, package attributes, services, and store paths.
- A table/tree alternative to every graph.
- “Why is this here?” and “What would this affect?”
- One-hop and bounded dependency expansion.
- Filters for authored, effective, observed, inherited, unknown, and failed.
- Saved views and stable layouts.
- Explicit visual undo before deployment.
- A reviewable change set after any semantic edit.
- A way to expose all packages even when default groups are collapsed.

React Flow is a plausible implementation tool, but its performance and accessibility facilities still require application-level design. The canvas library does not provide Nix semantics, a safe deployment engine, or complete accessibility by itself. [S18] [S19]

## 7.4 n8n and Railway as inspiration

Borrow approachable node search, contextual inspectors, nested groups, clear connection handles, status indicators, and deployment review. Do not copy workflow execution semantics into declarative configuration.

A connection in this product usually states a relationship that must remain true after deployment. It is not necessarily an instruction to run the destination after the source, nor a stream of execution events.

## 7.5 Example of a focused connections view

```mermaid
flowchart TB
    subgraph hosta["Machine: application"]
        proxy["Reverse proxy"]
        app["Application"]
        monitor["Monitoring"]
    end
    subgraph hostb["Machine: database"]
        db["PostgreSQL"]
        backup["Backup service"]
    end
    proxy -->|"HTTP route"| app
    app -->|"Database binding"| db
    backup -->|"Backup interface"| db
    monitor -->|"Health probes"| app
    monitor -->|"Health probes"| db
```

This is a proposed example for components with tested connection contracts. Selecting Application opens its packages, source definitions, storage claims and runtime evidence using the same component identity. The Packages and Storage views expose their own relationships and allow complete table inspection. Each view answers a specific question while retaining navigation to the rest of the system.

# 8. Automatic forms and semantic connections

## 8.1 Generic forms should come from the actual project

NixOS option documentation can be exported in JSON, including descriptions, type information, declarations, and examples. It is useful input for editors, but documentation JSON is not a universal executable schema. Custom types, generated submodules, freeform values, and context-sensitive defaults need more care. [S20] [S21]

| Option kind | Default editor |
|---|---|
| Boolean | Toggle with unset/inherited distinction |
| Integer/float | Numeric field with explicit validation status |
| Enum | Selection list |
| String | Literal string editor |
| List | Ordered list editor |
| Attribute set | Named entries and nested properties |
| Optional/null type | Separate absent/null/value states |
| Package | Input-aware package selector |
| Path | Path selector with source/runtime classification |
| Named submodule | Instance editor, preserving keys |
| Function/custom/opaque type | Source-owned expression or adapter-provided editor |
| Read-only/internal option | Inspector; no default write control |

Use the type's actual checks through Nix evaluation. Do not claim that browser-side validation reproduces every Nix predicate.

The forms should use the same pinned project options that will be built, including imported custom modules. A global option catalogue is helpful for discovery but cannot be the final compatibility authority.

MyNixOS already provides type-directed option editing and uses raw Nix expressions when an option type is not supported. This is evidence that broad generic editing is practical and that fallback boundaries are necessary. [S22]

## 8.2 A port number does not define an integration

A numerical port type cannot tell us:

- TCP or UDP.
- IPv4 or IPv6.
- Bind address or network namespace.
- Whether it should be public.
- Whether another application supports the protocol.
- Authentication method or credentials.
- TLS requirements.
- Database schema or extension compatibility.

Semantic connections require a small contract supplied by the component author or an adapter maintainer.

## 8.3 Component contract

Every enhanced component should declare:

1. Stable component and instance identity.
2. Supported Nix module application and platforms.
3. Native Nix implementation.
4. Configuration options and presentation metadata.
5. Provided and required interfaces.
6. Interface versions and compatibility conditions.
7. Instance and machine cardinality.
8. Resource ownership: ports, paths, users, disks, names.
9. Persistent state and backup needs.
10. Secret references and delivery requirements.
11. Activation, restart, reboot, and migration effects.
12. Health checks and their limits.
13. Upgrade, removal, and recovery policy.
14. Test fixtures and tested version matrix.

The contract should be declarative data plus a native Nix implementation. Do not require community authors to ship arbitrary frontend JavaScript just to provide an icon or connection.

## 8.4 Example: connecting an application to PostgreSQL

The provider represents a logical database capability, not merely TCP port 5432. It can expose database name, endpoint, authentication reference, TLS policy, and declared compatibility.

The consumer declares that it supports the corresponding contract. The connection implementation then proposes changes such as:

- Select local Unix socket or routable network endpoint.
- Create or select the intended database and role.
- Configure the application to use them.
- Bind an existing or newly provisioned secret reference.
- Add narrowly scoped network policy if needed.
- Declare local unit relationships where applicable.
- Add application-specific readiness checks.
- Record the persistent data owner and removal policy.

A PostgreSQL connection is not interchangeable with an arbitrary HTTP connection. Nor should a connection to a database automatically expose it to the Internet.

Readiness is separate from systemd start ordering. systemd documents ordering dependencies independently from requirement dependencies; neither alone establishes application-level readiness. [S23]

## 8.5 Connection deletion and cycles

Deleting a wire must show the resulting configuration changes. It may disconnect a client without deleting its database, credentials, or data.

Resource deletion is a separate operation with an explicit retention policy. Names used for data directories or identities should be stable IDs rather than mutable display labels.

Different graphs have different cycle rules. Network topologies may contain cycles. Mutually referring services may be legitimate. Some startup-order cycles are invalid. Reject cycles in the relevant semantic relation instead of banning all cycles in the universal model.

# 9. The controller and its trust boundaries

## 9.1 Components

| Component | Responsibility |
|---|---|
| Browser interface | Views, edits, review, status, accessible alternatives |
| Project service | Repository access, ownership, revisions, semantic transactions |
| Evaluator workers | Bounded Nix evaluation and schema extraction |
| Build adapter | Native builds, caches, remote builders, logs |
| Planner | Source/closure/effect diff and deployment preconditions |
| Deployment adapter | Local activation, SSH, or a selected fleet backend |
| Target executor | Small privileged interface tied to exact approved plans |
| Observer | Read-only host state with timestamps and scoped access |
| Job journal | Durable phase transitions, receipts, reconciliation |
| Component registry | Discovery and metadata, never a mandatory runtime authority |

Use one backend implementation language initially. TypeScript for the interface is an implementation recommendation; Rust or another strongly supported backend language can suit process supervision and privileged boundaries. Choose according to the team's competence. Nix remains the semantic engine in every case.

Start with documented CLIs and a small versioned Nix extraction layer. Avoid binding the whole product directly to unstable internal evaluator ABI. If later measurements justify in-process evaluation, isolate that change behind the same adapter boundary.

## 9.2 Privilege separation

The web service should not be a root shell with a canvas attached. Evaluating a project, reading logs, creating a draft, building a system, and deploying as root are distinct permissions.

A user allowed to deploy arbitrary NixOS modules has effectively powerful administrative authority: activation can change privileged system behaviour. A component permission manifest does not sandbox arbitrary Nix code. Restricted operators need approved components and constrained actions, not an unrestricted expression field behind a reassuring badge.

The privileged executor should accept structured actions referring to exact approved revisions and store paths. It must revalidate the source/plan identity, target identity, signatures or trust requirements, and deployment lease. User strings must not be interpolated into shell commands.

## 9.3 Durable execution

A browser disconnect must not determine deployment outcome. Job progress is persisted and reconnectable.

Each job records:

- Plan ID and content digest.
- Source revision and input locks.
- Target machine identity.
- Base and proposed system closures.
- Current phase.
- Expected and observed generations.
- Secret references and provisioning receipts.
- Lease/fencing token where multiple controllers exist.
- Health evidence and timestamps.
- Recovery classification.

If the controller loses contact after dispatching a step, the state is uncertain until reconciled. Do not blindly repeat a potentially non-idempotent migration.

# 10. Changes, builds, deployment, and recovery

## 10.1 Explicit state model

Track at least these separately:

| State | Meaning |
|---|---|
| Draft | Unapplied authored change |
| Evaluated | Nix accepted the requested projection/target |
| Built | Target closure exists |
| Staged | Required closure has reached the target |
| Selected profile | System profile points to a generation |
| Running/activated | Live system reports the selected activated configuration |
| Next boot | Boot configuration intended for the next restart |
| Booted kernel/base | What actually booted |
| Healthy | Defined probes passed with a timestamp |
| Last known good | Explicitly retained recovery reference |

NixOS activation can restart services and perform changes after a build completes. Immutable store objects and profile switching do not make every live effect one database-style transaction. An upgrade can also change durable application state. [S24]

## 10.2 Deployment sequence

1. Capture an immutable source snapshot.
2. Validate schema, ownership, and connection contracts.
3. Evaluate with the pinned environment and explicit policies.
4. Build each affected target system.
5. Run relevant integration tests.
6. Compute source, option, package/closure, and known native/adapter-declared effect differences. Mark uncharacterised script effects explicitly.
7. Bind authorisation to the exact immutable plan and resolved target set before mutation; an existing policy may supply this authorisation for permitted routine changes.
8. Check target identity, available storage, access, and recovery prerequisites. Acquire the target lease and recheck the expected generation immediately before mutation.
9. Pin the old recovery closure and required recovery material. Arm an independent watchdog before access-sensitive changes.
10. Prepare and stage secrets according to backend-specific lifecycle phases. Active credential rotation is a separate authorised step with compatibility/recovery checks.
11. Copy and retain the required target closures.
12. Apply according to the tested adapter's activation semantics.
13. Verify management access and application health; reconcile live state and next-boot selection independently.
14. Commit success or enter a defined recovery state.
15. Maintain last-good retention according to policy and reconcile uncertain targets before further mutation.

Do not assume nix flake check builds every machine configuration. It checks designated output shapes and builds the checks outputs; explicitly build the affected system toplevels and run the intended tests. [S25]

A dry run is evidence about a plan, not proof that an activation script, database migration, or hardware transition will succeed. NixOS dry activation can execute snippets declared as supporting dry activation; it relies on those snippets honouring dry-mode behaviour and is not an isolation guarantee for untrusted code. [S53]

## 10.3 Rollback classes

| Change class | Default policy |
|---|---|
| Change with compatible activation/state effects | Configuration rollback when health/reachability checks support it; a package-version edit alone does not establish compatibility |
| Service restart | Report downtime and verify restart outcome |
| Kernel/initrd/boot change | Staged reboot plan and boot-health verification |
| Database schema/major-version change | Explicit migration with backup/restore or forward recovery |
| Disk repartitioning/encryption | Separate destructive workflow and out-of-band recovery |
| Secret rotation | Versioned delivery and consumer transition; account for revoked credentials |
| Cloud/DNS/IAM change | External provider plan and reconciliation |
| Multi-host change | Ordered rollout with per-host outcomes and compatibility window |

deploy-rs demonstrates target-side rollback mechanisms for certain deployment failures. Such tooling is useful, but it does not make application data or a fleet-wide distributed change automatically reversible. [S26]

For access-sensitive changes, a target-side watchdog can restore a retained configuration if confirmation does not arrive. It must be tested on the selected backend. It cannot guarantee recovery from a broken bootloader, lost disk, power failure, or revoked external credential.

## 10.4 Persistent application state

Model a StateResource separately from a Component. Fields should include data location, format or schema version where known, owner, backup policy, restore procedure, and compatibility with application versions.

Preserve the existing system.stateVersion unless a deliberate, reviewed migration changes it. Current NixOS source also contains per-module state revision machinery; treat it as capability-detected metadata, not a universal migration engine. [S27]

Backups need restore tests. A scheduled backup task with no successful receipt is not evidence of protection. Consistent database backup may require application-level procedures rather than an arbitrary filesystem copy.

A configuration rollback following a schema migration may make the application less compatible with its data. The planner must be able to say “automatic rollback unavailable; use the documented recovery procedure.”



# 11. Coverage of the whole machine

The software needs a capability matrix for subsystems, not merely a catalogue of attractive application cards.

| Subsystem | Required representation | Important boundary |
|---|---|---|
| Packages and variants | Requests, resolved packages, outputs, provenance | Not every store object has recoverable package metadata |
| Services and programs | Enablement, config, units, resources, health | Package installation and service activation differ |
| Users and groups | IDs, membership, authentication, home ownership | Identity changes can alter access to existing files |
| Permissions | Files, capabilities, privilege grants, policies | A static declaration does not prove all runtime access |
| Boot | Bootloader, kernel, initrd, specialisations, booted state | A live switch cannot prove the next boot will succeed |
| Hardware | Devices, drivers, firmware, CPU/GPU requirements | Actual hardware support needs hardware-specific testing |
| Filesystems | Mount graph, filesystems, swap, quotas | Declarative intent does not make arbitrary repartitioning reversible |
| Encryption | Encrypted volumes, unlock method, secret phase | Early boot needs its own delivery/recovery design |
| Networking | Links, addresses, routes, DNS, VPNs, namespaces | Declared route and observed reachability differ |
| Firewall | Protocol, source/destination, interface, scope | A simple allowed-port list is not complete network policy |
| Reverse proxy/TLS | Routes, domains, upstreams, certificates | DNS and certificate issuance may involve external systems |
| Systemd | Services, sockets, timers, paths, targets, ordering | Ordering, requirements, activation, and readiness differ |
| Desktop | Display manager, compositor, fonts, audio, input | User preferences may remain application-managed |
| Locale and time | Timezone, locale, keyboard, synchronisation | Applications can have their own local settings |
| Nix daemon | Stores, builders, caches, trust, GC policy | Trust settings may grant powerful system access |
| Home Manager | User packages, dotfiles, user units | Separate module class and activation/collision rules |
| Development | Shells, language toolchains, project services | A dev shell is not automatically a persistent production service |
| Containers | Image digest, volumes, network, resource limits | Image contents and downloads need separate inventory |
| Virtual machines | Guest definition, disks, networking, host placement | A guest has its own system and mutable state |
| Monitoring | Logs, metrics, checks, timestamps | Lack of observation cannot mean healthy |
| Backups | Data owner, destination, schedule, receipts, restores | Successful restore is a different fact from scheduled backup |
| External infrastructure | Cloud instances, DNS, buckets, IAM | Separate provider state and transaction boundaries |

Home Manager supports user-level configuration and NixOS integration. nix-darwin applies a related module approach to macOS, while development-environment tools such as devenv have their own project/runtime scope. These should become explicit adapters, not options mixed indiscriminately into the NixOS namespace. [S28] [S29] [S30]

Application-owned mutable configuration also needs explicit treatment. Database-backed preferences, browser profiles, GUI application settings, downloaded plugins, and in-app state do not become declarative because their application package is in Nixpkgs. Use a native declarative module or a tested application adapter where available; otherwise label the state as externally managed, preserve it, and include it in the appropriate backup policy.

For a pure NixOS first release, other scopes can be discovered and labelled before automated editing is supported. Do not claim “everything managed” when the interface has only found system-wide packages.

# 12. Networking: how lines become real, testable changes

Represent a network connection in layers:

1. **Application compatibility:** both sides support the same interface contract.
2. **Endpoint identity:** host, port or socket, protocol, and namespace.
3. **Routing:** an intended path exists between the relevant namespaces.
4. **Policy:** firewall and identity rules allow the intended communication.
5. **Authentication:** credentials and trust roots are present.
6. **Readiness:** the provider is ready for this consumer's operation.
7. **Observation:** a probe confirms a particular result at a particular time.

The UI can show a single high-level edge by default, but selecting it must reveal these conditions. A green line must mean a named check passed, not simply that the user drew a wire.

## 12.1 Network-specific cases

The implementation must account for:

- IPv4 and IPv6 independently.
- Wildcard binds, loopback, and explicit addresses.
- TCP, UDP, Unix sockets, and unsupported protocols.
- Per-container or per-VM network namespaces.
- Reverse proxies, load balancers, and translated addresses.
- DHCP and changing addresses.
- Split DNS and service-discovery names.
- NAT, carrier-grade NAT, and absent inbound reachability.
- VPN membership and peer identity.
- Overlapping subnets.
- Multiple firewall managers or network managers.
- Socket activation and intentional shared sockets.
- Multi-homed hosts and return paths.
- Offline targets and stale telemetry.
- Changes to the management route used for deployment.

A static listener check should include protocol, address family, bind address, namespace, and intentional sharing. It should report a possible collision when runtime details are unknown rather than equating every equal port number with a proven conflict.

Choose one authoritative configuration owner for each interface or policy domain. Do not let two unrelated integrations silently configure the same interface through incompatible managers.

## 12.2 Moving a service to another machine

A drag operation that changes placement is a semantic action. It may require a different endpoint, secret delivery, firewall rules, architecture-compatible package, data migration, and a maintenance window.

Before committing, show the resolved declared effects, the coverage of the available adapters, and any unknown consequences. Permit automated relocation only when the required state, networking, identity and compatibility procedures are supported; otherwise preserve the draft and block the move. Changing a node's position within the same view is only a layout action.

# 13. Storage, installation, and boot

## 13.1 Installing the manager on existing NixOS

A future installation interface can provide a native NixOS module and package. The module starts the controller with a dedicated account, restricted repository access, local authentication, and a narrow privileged helper.

The onboarding flow should:

- Locate or accept the project entry point.
- Display detected Nix/NixOS versions and architecture.
- Identify current configuration ownership.
- Start with observation and an unchanged evaluation.
- Offer a reviewable import of the manager module.
- Configure backups of its own project/journal state.
- Verify ordinary CLI maintenance and uninstall procedures.
- Retain a recovery method independent of the browser.

No reinstall should be required simply to manage an existing NixOS machine.

## 13.2 Bare-metal installation is a separate mode

nixos-anywhere supplies remote installation primitives, and Disko supplies declarative disk layout tooling with explicit destructive and mounting modes. These are useful adapters, not permission to turn routine Apply into implicit disk formatting. [S31] [S32]

Before an installation or destructive storage action, bind the target to concrete device identity, size, current usage, and a reviewed plan. A template should refer to a required disk role; deployment binds that role to the user's actual disk.

Device paths such as /dev/sda are not adequate persistent identity for a reusable system template. Account for cloned identifiers, removable devices, multipath storage, RAID/ZFS membership, and encrypted disks through supported adapters or explicit unsupported status.

## 13.3 Boot recovery

Classify whether a change affects:

- Live user-space services.
- Kernel modules.
- Kernel or initrd.
- Bootloader configuration.
- Firmware or secure-boot signing.
- Disk encryption/unlocking.
- The root filesystem or storage topology.

Tested automatic live rollback should not be advertised as tested boot recovery. For critical boot changes, require an available console/rescue procedure or a proven boot fallback for the supported hardware/bootloader combination.

Protect the previous recovery closure and its required secrets from premature garbage collection. Keep boot health separate from a successful reboot command.

# 14. Secrets, trust, and the community boundary

## 14.1 Secret representation

A visual secret node represents a secret reference and its lifecycle, not a plaintext value stored in the graph.

Its metadata includes:

- Identity and intended consumers.
- Backend and delivery phase.
- Target path or credential mechanism.
- Ownership and permissions.
- Rotation version or epoch.
- Provisioning and revocation status.
- Recovery requirements.

sops-nix decrypts configured secrets during activation and provides native integration with several deployment methods. Its exact secret rollback and early-boot behaviour must be assessed for the chosen backend and configuration. [S33]

Plaintext secrets must not enter generated Nix source, ordinary store objects, shared template exports, build logs, or general observation caches. Some applications require environment variables or other imperfect mechanisms; the component contract should document the chosen delivery method and limit what the UI can expose.

## 14.2 Separate evaluation, building, and activation trust

Nix documents separate pure-evaluation, restricted-evaluation, build sandbox, and trusted-user settings. In particular, granting trusted-user authority is a highly privileged decision. These mechanisms must not be collapsed into a single “safe Nix” switch. [S34]

Proposed process boundaries:

- Metadata/rendering has no execution privilege.
- Evaluation sees only approved source inputs and a constrained environment.
- Builders have explicit resource and network policy.
- Deployment authority is target-scoped and bound to an approved plan.
- Runtime collection reads only permitted fields.
- Secrets are provisioned through a separate path.

Disable automatically accepting flake-supplied trust configuration. Verify remote host identity. Treat cache keys, sources, binary artifacts, and deployment privileges as separate trust decisions.

## 14.3 Sharing is also code distribution

A signed module or published manifest is evidence about origin and integrity, not proof that its behaviour is harmless. Native modules can arrange powerful system changes.

Registry metadata should therefore show:

- Exact source revision and licence.
- Maintainer identity and maintenance status.
- Tested compatibility matrix.
- Declared resource and privilege effects.
- Test results and their scope.
- Known migration restrictions.
- Whether the package is curated, self-published, or locally modified.

The default presentation extension format should be data only. If executable UI plugins are eventually supported, give them a separate extension permission boundary. Thymis explicitly documents the privilege implications of external modules, demonstrating why plugin trust cannot be inferred from a friendly interface. [S35]

For the user's first version, local access and administrative control should be simpler than multi-tenant Internet hosting. Public remote administration should require its own reviewed authentication and threat model.

# 15. Fleet orchestration and the role of Clan

## 15.1 Fleet configuration is more than a loop over machines

A rollout needs:

- An immutable desired revision.
- A resolved target list, even when selected by tags.
- Per-target compatibility and capability checks.
- Batch and availability policies.
- Explicit dependencies between migrations and consumers.
- Secrets and access prerequisites.
- Per-host receipts and health.
- A stop/reconcile policy for partial completion.

Tag changes can alter the target set without changing a component. Show that expansion before deployment.

Quorum services require service-aware sequencing. Two hosts can temporarily run different versions after a partial rollout; the component must declare whether that skew is supported. A failed target must not produce a fleet-wide success badge.

## 15.2 Recommended backend strategy

Start with a native local backend. Add one tested SSH/remote-deployment path. Introduce Clan through a versioned adapter when its benefits outweigh the additional compatibility surface.

Do not let several backends independently own the same machine's deployment and secrets without an explicit coordination model.

Clan contributes inventory, roles, distributed service composition, machine tooling, and secret workflows. However, its documented inventory JSON is internal; library methods handle merge/unmerge and priority semantics. A proposed future REST frontend is not proof of a stable public REST API today. [S36]

Clan's exports documentation explicitly marks the mechanism experimental. Its 26.05 release documentation expects a matching Nixpkgs baseline, so combining the latest NixOS with an older Clan baseline is not automatically supported. [S37] [S38]

This changes the earlier recommendation: use Clan where it helps, but do not make the entire visual model depend on its internal inventory schema.

## 15.3 Export and secret prerequisites

Export must preserve more than the generated system module. Clan's native-rebuild guide describes required vars provisioning before a bare nixos-rebuild workflow when vars are used. A runnable export therefore needs the source and deployment prerequisites, not just a flake file. [S39]

A complete exit package should include:

- Native entry points and pinned library sources.
- Machine bindings and clearly separated private requirements.
- Secret backend instructions and required encrypted artifacts where appropriate.
- Build/deployment commands for the chosen backend.
- Recovery and state-migration procedures.
- A manifest of external resources that remain outside the project.
- Optional archived closures/inputs for offline recovery.

# 16. External infrastructure

A NixOS configuration describes the operating system on a machine. Creating the cloud VM, allocating an IP address, changing DNS, or managing a cloud bucket may need another provider.

If adding OpenTofu or a cloud API:

1. Maintain the provider's native state and locking.
2. Produce a separate external-resource plan.
3. Bind authorisation to the exact provider plan, apply it through the provider's native lifecycle, and reconcile readiness and uncertain outcomes before using the resulting resources.
4. Distinguish externally created identifiers from Nix-generated values.
5. Snapshot required non-secret outputs into an explicit deployment input. Route provider passwords, tokens and credentials through the secret backend; never place them in Nix-evaluated snapshots or the store.
6. Evaluate/build the dependent Nix configuration.
7. Reconcile external and host outcomes separately.

OpenTofu documents its own plan and state-locking mechanisms. The canvas should expose those boundaries instead of claiming a single cross-provider atomic transaction. [S40] [S41]

A provider timeout may occur after a resource was created. Reconcile by identity or an idempotency mechanism before retrying. Deleting a canvas node must not automatically destroy a billable resource or persistent bucket.

Keep dynamic provider queries out of ordinary reproducible Nix evaluation. Where a value must be discovered, make discovery a named operation and record its result as a versioned input or external observation.

# 17. Shareable components and complete systems

## 17.1 Units of sharing

| Unit | What is shared | What must stay parameterised |
|---|---|---|
| Package selection | Pinned package reference or recipe | Target platform and variant requirements |
| Module | Native declarations and implementation | Consumer configuration |
| Profile | Reusable package/service defaults | Users, machines, local overrides |
| Service component | Native module plus semantic contract | Secrets, data paths, endpoints |
| Stack | Components and typed bindings | Placement and external dependencies |
| Machine template | System composition and requirements | Hardware identity and host-specific secrets |
| Fleet template | Machine roles, networks, distributed services | Actual hosts, domains, addresses, credentials |

A shared template should contain requirements such as “one writable data volume” or “a GPU supported by this component,” rather than blindly copying its author's device paths and production identifiers.

## 17.2 Template import flow

1. Fetch the exact chosen version.
2. Inspect source, effects, tests, and compatibility.
3. Resolve dependencies using the consuming project's lock context.
4. Ask for required bindings or mark them unresolved.
5. Check resource collisions and component cardinality.
6. Generate a reviewable native-Nix draft.
7. Evaluate and build against the actual targets.
8. Test the supported connections.
9. Deploy through the normal plan workflow.

No component should silently substitute “latest” when its pinned dependency is unavailable.

A component's own development lock file does not independently determine the final consuming system. The final resolved input graph and its overrides must be recorded. Flake input composition and follows relationships need native handling. [S42]

## 17.3 Versioning dimensions

Keep these separate:

- Editor project-schema version.
- Component contract version.
- Component implementation source revision.
- Nixpkgs/input revision.
- Application package version.
- Persistent data/schema version.
- Controller API/executor protocol version.

Updating a layout renderer should not change the system derivation. Updating a component contract should provide a deterministic migration of authored intent. Updating an application major version may require a data migration even if the component schema has not changed.

Use a finite, published test matrix. Community modules outside it can remain importable through source, but their compatibility must not acquire an unearned “supported” badge.

## 17.4 Deletion and lifecycle

Every persistent component needs policies for:

- Disconnect.
- Disable.
- Remove configuration.
- Retain data.
- Archive data.
- Destroy data.
- Revoke credentials.
- Remove external infrastructure.

These are distinct actions. A visual Delete key should first ask which semantic action the user intends when more than a layout deletion is possible.

A rename must preserve stable identity unless a migration is deliberately requested. Display names should not automatically become database names, volume IDs, UID/GID values, or machine credentials.

# 18. Maintainability and performance

## 18.1 What the core team maintains

The maintainable division is:

- The core team maintains native source ownership, extraction adapters, generic forms, package identity, the view system, revision checks, job execution, and security boundaries.
- Component authors maintain their service contracts, native integrations, migrations, and tests.
- Nixpkgs and upstream modules remain responsible for package recipes and native service configuration.
- Deployment adapters maintain their own capability/version mapping.

Avoid copying thousands of option definitions into the application. Generate or extract them from the actual pinned project. Presentation hints can improve a form without becoming another semantic schema.

Nevertheless, this is not a low-maintenance product. Release changes, stateful integrations, privileged operations, and recovery are substantial ongoing responsibilities. The architecture limits duplicated work; it does not remove the operational burden.

## 18.2 Performance design

Do not re-evaluate the entire project on every pointer movement or keystroke.

Recommended techniques:

- Cache by complete semantic input digest, not merely filename or repository branch.
- Include evaluator flags, package-set configuration, overlays, imported sources, and platform in cache identity.
- Keep layout-only state outside semantic inputs; exclude it from cache keys only when that separation is established.
- Debounce edits and evaluate a selected projection first.
- Reuse successful metadata for immutable revisions.
- Use bounded worker processes with cancellation.
- Page package inventories and limit visible graph expansion.
- Compute layouts away from the UI thread.
- Preserve the last successful snapshot with a clear stale label.
- Keep runtime telemetry on a separate refresh path.

Nix path-info does not automatically build missing paths; missing or unrealised objects must be represented explicitly instead of turning a listing failure into “no dependencies.” JSON formats and experimental command interfaces can change, so capability detection belongs in the Nix adapter. [S43]

## 18.3 Measurement plan

Before publishing performance promises, benchmark representative fixtures:

- A minimal host.
- A desktop with Home Manager.
- A service-heavy host.
- A multi-host project.
- Large realised stores with many historical roots.
- Deep module imports and custom option types.
- A project with expensive evaluation or IFD.
- An offline project with pre-populated caches.

Measure time to first useful view, complete inventory coverage, incremental evaluation, peak memory, cancellation latency, and interaction responsiveness. A graph should show visible counts, total counts, and pagination state so virtualisation never appears as missing resources.

# 19. Existing projects and build-versus-reuse choices

| Project | Verified contribution | Recommended use |
|---|---|---|
| MyNixOS | Type-directed forms, imports, and native release exports | Study its editing and fallback model |
| Thymis | Web-based NixOS device/fleet management and generated projects | Study lifecycle and controller architecture |
| Clan | Inventory, roles, distributed services, vars, machine tooling | Optional versioned backend |
| NixoScope | Module graph visualisation | Precedent for source-composition view |
| nix-tree | Store-closure and derivation exploration | Precedent for package reasoning UX |
| nix-du | Root/reference-based storage visualisation | Precedent for retention and size explanations |
| nix-inspect | Interactive evaluated-value inspection | Precedent for generic inspection |
| Home Manager | User environment modules | Separate user-scope adapter |
| rnix-parser | Nix parsing | Candidate for preserving supported source syntax |
| nixd | Nix language-server integration | Candidate for advanced source assistance |
| React Flow | Node/edge interaction and rendering | UI library, not configuration engine |
| nixos-anywhere / Disko | Installation and disk primitives | Separate provisioning adapters |

These are precedents and components, not an assertion that any one already supplies the entire desired product. Sources for the above capabilities include the project documentation and repositories. [S18] [S19] [S22] [S28] [S31] [S32] [S36] [S44] [S45] [S46] [S47] [S48] [S49] [S50] [S51] [S54]

The strong product hypothesis is: **make the relationships among source, effective configuration, packages, runtime, and deployment understandable and safely editable in one place.**

# 20. Proposed native authoring interface

The following is a design specimen. The schema names are proposed product interfaces and do not exist in NixOS today.

~~~nix
# canvas/intent.nix -- illustrative managed authoring schema
{
  schemaVersion = 1;

  machines.home = {
    platform = "x86_64-linux";
    nativeModule = ../hosts/home/configuration.nix;
  };

  components.tools = {
    kind = "package-set";
    machine = "home";
    packages = [
      { input = "nixpkgs"; attributePath = [ "git" ]; }
      { input = "nixpkgs"; attributePath = [ "curl" ]; }
    ];
  };

  components.database = {
    kind = "postgresql";
    machine = "home";
    dataResource = "app-data";
  };

  components.application = {
    kind = "example-application";
    machine = "home";
  };

  bindings.appDatabase = {
    interface = "postgresql.connection.v1";
    consumer = "application.database";
    provider = "database.app";
    credentialRef = "app-database";
  };
}
~~~

This file describes intent. The pinned Nix component library resolves package references, checks the declared schema, and returns native module contributions. It should not convert arbitrary strings into executable expressions.

The UI edits the supported literal declarations and preserves stable IDs. An arbitrary expression in one field changes that field's capability to source-owned; it must not be silently evaluated and replaced with a literal snapshot.

An exporter may produce an ordinary module such as:

~~~nix
{ pkgs, ... }:
{
  environment.systemPackages = [
    pkgs.git
    pkgs.curl
  ];
}
~~~

The database binding deliberately has no invented universal implementation here. Its endpoint, authentication, role provisioning, networking, and readiness depend on the particular tested provider/consumer pair. That adapter must exist before the UI offers a valid automatic connection.

`app-data` and `app-database` are required bindings omitted from this specimen. The composition layer must reject deployment until matching state-resource and secret-reference declarations are supplied; it must not invent storage or credentials.

## 20.1 Managed-syntax contract

Before building the editor, publish the exact supported subset:

- Literal scalar values.
- Literal ordered lists.
- Attribute paths represented as segments, including quoted names.
- Source paths with clear resolution context.
- Explicit input/package references.
- Declared native module references.
- Supported condition/reference nodes, if introduced.
- Opaque expression/source values that remain untouched.

Use a real parser or a structured emitter. Text substitution is insufficient for quoting, interpolation, nested attribute names, comments, and relative paths.

The same semantic edit must have the same result whether submitted by the canvas, a form, CLI, API, or future AI assistant. AI may propose changes, but it must pass the same revision, validation, and deployment gates.

# 21. Validation and release gates

NixOS provides multi-machine VM integration testing through its test framework. This can validate real service interactions and failure scenarios, beyond checking whether generated text parses. [S52]

## 21.1 Essential test classes

| Test class | What it must establish |
|---|---|
| Native semantic equivalence | Visual edits produce the intended evaluated native values |
| No-op adoption | An empty managed authoring layer introduces no unexplained behavioural change; controller installation and expected source/provenance changes are assessed separately |
| Syntax preservation | Unowned and opaque source remains unchanged |
| Package coverage | Every selected-scope object appears or has an explicit discovery error |
| Type/merge conformance | Nix remains authoritative for conflicts, ordering, and custom types |
| Connection integration | Endpoint, credentials, network policy, and readiness actually work |
| Export independence | A fresh checkout works without the controller process |
| Secret handling | Sentinel secrets do not enter forbidden outputs |
| Concurrency | Stale edits and stale deployment plans are rejected |
| Fault recovery | Controller/transport/target failures lead to explicit outcomes |
| Stateful upgrade | Supported migration and restore paths are exercised |
| Hardware support | Certified boot/storage/driver combinations pass physical-device tests |
| Accessibility | Core operations work without dragging, colour perception, or a pointer |

The appendices enumerate 166 specific cases. They are acceptance requirements, not a statement that a prototype has passed them.

## 21.2 Proposed implementation sequence

**Gate 0 — Prove the semantics.** Choose the native managed subset, one pinned toolchain, source-ownership rules, and package identity model. Prove no-op adoption, ordinary Nix export, and layout independence.

**Gate 1 — Build an excellent explorer.** One machine; all selected package/profile/closure scopes; module/option inspection; source links; generations; truthful runtime freshness. Package visibility is a first-release requirement, not an optional later feature.

**Gate 2 — Add controlled editing.** Packages, ordinary option forms, source-owned fallback, native evaluation, build previews, and local apply with durable receipts and recovery.

**Gate 3 — Prove a real connection.** A small curated application/database example with local and remote variants, explicit credentials, private routing, readiness, backup/restore, and disconnect behaviour.

**Gate 4 — Add sharing.** Publish component contracts, template parameter binding, exact dependency resolution, compatibility checks, migrations, and native export.

**Gate 5 — Add a small fleet.** Per-host status, staged rollout, partial failure, access recovery, and one tested remote backend. Add Clan only through the declared compatibility profile.

**Gate 6 — Expand high-risk domains.** Physical installation, storage topology changes, boot recovery, external resources, and additional architectures. Each domain earns automation through its own tests.

This sequence does not reduce the long-term scope. It prevents a broad interface from appearing complete before its underlying guarantees exist.

## 21.3 First convincing demonstration

The prototype should demonstrate all of the following in a disposable test environment:

1. Open an existing native project without rewriting it.
2. Show every object in its selected active closure.
3. Explain an indirect package dependency.
4. Add a package visually and show the exact source/effective/closure diff.
5. Connect a supported application to a database.
6. Reject a deliberately incompatible connection.
7. Show inherited and conflicting option definitions honestly.
8. Preserve a custom opaque module unchanged.
9. Recover from a deliberately interrupted deployment.
10. Export and rebuild the project without the UI.
11. Keep layout changes from changing the built system.
12. Report a failed health check as failed, even when the build succeeded.

A polished canvas without these demonstrations would validate appearance rather than the difficult engineering assumptions.

# 22. Decisions still requiring implementation evidence

The research supplies concrete handling policies, but the following must be proven before the corresponding support claim is made.

| Question | Chosen handling now | Evidence required |
|---|---|---|
| Can arbitrary existing Nix be edited losslessly? | No universal rewrite; owned subset plus preserved source | Parser/round-trip corpus and no-op tests |
| Does every target expose module graph/provenance metadata? | Capability gate; source view remains available | Exact pinned-version extraction tests |
| Can every custom type generate a form? | Native/source fallback | Supported-type matrix and error fixtures |
| Are source and output identities recoverable everywhere? | Preserve unknown provenance | Mixed-cache/profile/overlay inventory fixtures |
| Is a generic service connection safe? | Only registered contracts may auto-connect | Provider/consumer VM tests |
| Can data upgrades be automatically reversed? | Block unless a tested path exists | Version-specific migration/restore tests |
| Can a boot failure be recovered automatically? | Require supported rescue/fallback | Hardware/bootloader fault testing |
| Is the chosen Clan version compatible? | Optional adapter; no inferred compatibility | Pinned source evaluation and deployment matrix |
| Will large inventories remain usable? | Paged tables and bounded graph expansion | Representative performance benchmarks |
| Can the controller safely update itself? | Independent executor and durable journal | Crash/reconnect/schema-migration tests |
| Can an unfamiliar failure be classified? | Preserve evidence, stop dependents, mark outcome unknown | Fault injection and incident-review process |

An unresolved capability is visible and disabled for automation. It is not a silently deferred assumption inside an enabled button.

# 23. Final recommendation

Build a **native Nix configuration workbench with a visual system and infrastructure model**.

Its first value should be visibility: a user can understand what exists, why it exists, where it came from, what it depends on, what is running, and what a proposed change would affect. Its second value is safe composition: supported visual actions create ordinary Nix declarations and explicit, testable connections.

Do not attempt to turn every Nix expression into a universal service socket. Preserve arbitrary Nix as a first-class source boundary and expand the quality of visual support through reusable contracts.

The project becomes maintainable when the UI, component metadata, native semantics, runtime observations, and deployment responsibilities have clear ownership. It preserves the advantages of NixOS when the user's system remains a normal, inspectable, rebuildable Nix project even after the visual application is removed.



# Appendix A. Operational failure register

This register specifies proposed product requirements and acceptance tests. It is not a record of implemented safeguards or passed tests; these tests have not been run for the proposed software. Each supported operation must have an owner, a failure policy, and a recovery route. When the system cannot establish the outcome safely, it must retain evidence, stop dependent mutations, and report an unknown or unsupported result. The register covers practical failure classes; it is not a proof that all possible future faults have been eliminated.

The underlying boundaries are documented by [NixOS activation](https://nixos.org/manual/nixos/stable/), [Nix garbage collection](https://nix.dev/manual/nix/stable/package-management/garbage-collection), [Nix security settings](https://nix.dev/manual/nix/stable/command-ref/conf-file), [Clan deployment](https://clan.lol/docs/26.05/guides/nixos-rebuild), [systemd dependencies](https://www.freedesktop.org/software/systemd/man/latest/systemd.unit.html), [Disko operations](https://github.com/nix-community/disko/blob/master/docs/reference.md), and [OpenTofu state locking](https://opentofu.org/docs/language/state/locking/). Implementations must be validated against the exact supported tool versions.

In this table, **block** means explain an unmet precondition without silently disabling a safeguard. Tests involving disks, data, network loss, or power interruption belong in disposable test environments or a specifically authorized hardware test setup.

| # | Failure class | Required behavior | Acceptance/fault test |
|---|---|---|---|
| 1 | Invalid Nix syntax or conflicting options | Keep active generation; map evaluator error to project source/node | Inject syntax and conflicting scalars; no deployment begins |
| 2 | Evaluation recursion, timeout, memory exhaustion | Kill isolated evaluation; retain last valid view with stale label | Recursive expression and large generated attrs cannot freeze API |
| 3 | Evaluation requests an import-from-derivation build | Show policy requirement; permit only designated worker mode | Confirm normal inspector never triggers unrestricted builds |
| 4 | Missing or dirty project files | Snapshot explicit contents and revision; reject unresolved references | Untracked file in a Git flake gives actionable diagnosis |
| 5 | Lockfile would update during preview | Refuse implicit update; create separate update proposal | Repeated preview leaves input revisions unchanged |
| 6 | Incompatible Nix/tool/Clan/Nixpkgs versions | Capability check and blocked integration result | Test each supported version tuple; unknown tuple visibly unsupported |
| 7 | Unsupported package/target architecture | Report exact platform and dependency mismatch | aarch64 target from x86 builder requires supported builder/cross strategy |
| 8 | Unfree/insecure/broken package policy | Show package-specific decision; no global override | One exception does not enable all restricted packages |
| 9 | Build failure, missing source, cache outage | Preserve old system; retry build only with same pinned intent | Fail a download/build; no activation or lock update |
| 10 | Corrupt/untrusted store artifact | Verification failure; repair/rebuild from trusted origin | Alter/cache tamper is detected before activation |
| 11 | Nix or evaluator privilege escalation | Separate allowed from trusted daemon users | Web account cannot add cache keys/import arbitrary trusted paths |
| 12 | Malicious module/plugin/descriptor | Isolate evaluation/build; sanitize UI; require code trust for activation | File-read, script, HTML injection, and resource-exhaustion fixtures |
| 13 | Secret accidentally included in Nix or logs | Reject managed secret serialization; redact at source | Scan derivations, source bundles, previews, logs, exports for sentinel |
| 14 | Build worker becomes unavailable | Resume/rebuild elsewhere from immutable plan; no unknown activation | Stop worker during build and confirm target unchanged |
| 15 | Build fills disk/inodes/RAM | Quotas, preflight estimate, reserved recovery space | Exhaust each resource without corrupting controller/last-good |
| 16 | Target offline before staging | Pending/offline result with observation time | No falsely successful or silently skipped fleet host |
| 17 | Wrong DNS host or reused IP | Match pinned machine identity/SSH key before mutating | Replace DNS address with different host; abort |
| 18 | Target hardware changed after plan | Invalidate hardware-dependent approval | Swap disk/interface identity between plan and apply |
| 19 | Closure copy interrupted | Reconcile verified store paths; resume safe transfer | Disconnect midway; incomplete closure never activates |
| 20 | Staged closure garbage-collected | Create target deployment GC root before scheduling activation | Concurrent GC cannot remove staged/last-good closures |
| 21 | Unexpected manual/parallel deployment | Expected-generation compare and fencing; replan | Two controllers and one CLI cannot overwrite unknowingly |
| 22 | Browser closes or request retries | Durable job, operation ID, idempotent response | Duplicate HTTP request causes one activation |
| 23 | Controller crashes/reboots | Recover jobs from journal; reconcile target evidence | Crash before/after acknowledgement yields accurate state |
| 24 | Stale approval after graph edit | Bind approval to immutable plan digest | Old approval cannot activate newly edited configuration |
| 25 | Cancellation during remote operation | Stop new steps, record uncertain action, reconcile | Do not repeat destructive action merely to discover outcome |
| 26 | Switch inhibitor/critical component change | Choose boot/reboot workflow; never force by default | DBus/systemd critical change is shown as reboot requirement |
| 27 | Activation partially succeeds | Record actual units/profile/boot state; safe rollback or repair | Script fails after one service restart; never claim all-or-nothing |
| 28 | SSH/firewall/address change drops connection | Local watchdog; preserve old route until new route confirmed | Cut management connection before verification; recover independently |
| 29 | Intentional new SSH port/IP | Probe planned new endpoint without bypassing identity checks | Migrate to new port with no permanent false rollback loop |
| 30 | TCP/UDP or IPv4/IPv6 port collision | Validate protocol, bind address, family, namespace, socket policy | Same TCP/UDP port allowed where valid; wildcard conflicts rejected |
| 31 | Firewall allows but routing/DNS/auth fails | Distinguish policy from observed reachability/readiness | TCP reachable but DB auth fails → unhealthy connection |
| 32 | VPN/control transport dependency breaks | Independent rescue path or explicit recovery limit | Upgrade VPN on canary, verify fallback access |
| 33 | Service starts but is not ready | Connector-specific readiness and end-to-end check | Process exists while DB unavailable cannot pass health |
| 34 | systemd ordering misunderstood | Keep ordering/requirements/readiness separate | After alone does not automatically create/health-check dependency |
| 35 | User sessions retain old packages/services | Report session state and required restart/logout | Running user unit remains distinguishable after system rebuild |
| 36 | Live kernel differs from next boot | Reboot-pending state | Kernel upgrade does not report kernel applied before reboot |
| 37 | Bootloader/ESP failure or full /boot | Preflight boot storage, preserve rescue entries, report partial | Simulate full ESP and failed bootloader registration |
| 38 | Power loss at each deployment boundary | Durable checkpoints; inspect boot/profile/services on reconnect | Power-cut VM after every state transition |
| 39 | New kernel/initrd cannot boot | Tested boot fallback/rescue path or blocked unattended reboot | Boot deliberately failing kernel/initrd in test environment |
| 40 | Disk-unlock/TPM/Secure Boot incompatibility | Separate enrollment/recovery workflow; never infer from build success | Changed PCR/kernel plus recovery key and fallback boot drill |
| 41 | Wrong disk selected for install | Device identity/size/serial plan, not only /dev/sdX name | Device enumeration changes cannot erase a different disk |
| 42 | Partition formatting requested during routine update | Never silently invoke install/destructive Disko | A layout edit produces installation/migration plan, not auto-wipe |
| 43 | Filesystem resize, RAID/ZFS, mount migration | Per-storage adapter with offline/backup requirements | Unsupported conversion is blocked with manual procedure |
| 44 | Missing hardware driver/firmware | Hardware compatibility check and real-machine test gate | VM pass does not certify GPU/Wi-Fi/TPM support |
| 45 | Missing decrypt key at boot | Preflight secret phase and recoverable enrollment | Reboot without controller still decrypts legitimate service secrets |
| 46 | Initrd secret is provisioned too late | Explicit early-boot provisioning and adapter checks | Cold boot validates key availability, not only live test activation |
| 47 | Rotation changes secret but consumers retain old value | Ordered rotate/distribute/reload/verify contract | Old/new key overlap where supported; clients stay functional |
| 48 | Rollback would revive revoked secret | Security policy blocks unsafe rollback; rotate/forward repair | Compromised credentials never reappear as automatic fallback |
| 49 | Secret store unavailable or old secret revision missing | Recoverable blocked state; no fake rollback guarantee | Revert closure with missing key material yields explicit diagnosis |
| 50 | Recipient removed from shared system | Re-encryption plus actual credential rotation as needed | Removed host cannot obtain new secret; prior knowledge acknowledged |
| 51 | Database major/schema migration | Backup + compatibility/upgrade check + recorded migration | Upgrade and restore rehearsal with representative data |
| 52 | Migration fails or interrupted halfway | Resume only documented safe step; otherwise restore/repair | Crash migration at fault checkpoints; no blind rerun |
| 53 | OS rollback incompatible with current data | Block automatic downgrade; select known recovery path | New schema + old binary test cannot silently destroy state |
| 54 | Disable/remove service or volume node | Retain data; separate purge plan and ownership | Removing node never silently deletes database/backup files |
| 55 | Runtime app modifies its configuration | Show declarative vs runtime ownership/drift | Do not erase app-managed state during every UI refresh |
| 56 | Restore backup inaccessible/inconsistent | Track verification separately from scheduled/enabled | Restore to isolated target and verify application data |
| 57 | Backup and primary share failure domain | Display actual locations and risk; chosen policy | Destruction of primary host does not destroy sole recovery copy |
| 58 | GC deletes recovery generation | Protected roots/retention and impact preview | Concurrent cleanup retains last-good and active jobs |
| 59 | Store corrupt or derivation metadata absent | Verify/repair; explicit missing provenance | Binary-only import still visible without invented source info |
| 60 | Host containers/user profiles differ from system | Separate inventories and generations | Removing host package does not imply removal from container/user profile |
| 61 | Mutable OCI tag or runtime-downloaded extension | Pin digest/declare external owner or mark unpinned | Rebuild comparison catches registry/content changes |
| 62 | Fleet partial deployment | Per-host states, pause next batch, version-skew policy | Half hosts fail; no fleet-wide success badge |
| 63 | Quorum or singleton stateful service | Availability budget and service-aware sequencing | Never restart enough voters to lose quorum |
| 64 | Cyclic service dependencies | Staged bootstrap/late binding or explicit unsupported case | Cycle cannot deadlock planner or force an arbitrary order |
| 65 | Member added/renamed/deleted | Stable IDs, ownership, membership and credential lifecycle | Rename preserves data/identity; removal does not erase external assets |
| 66 | Cloud API timeout after possible successful mutation | Query provider state/idempotency key; reconcile first | Timed-out VM creation does not create duplicate on retry |
| 67 | OpenTofu stale/locked state or drift | Backend lock, fresh plan, private state/plan handling | Concurrent external apply rejected/replanned |
| 68 | Controller upgrades itself | Independent helper, durable job, protocol compatibility | UI dies during its upgrade; update result/recovery remains accessible |
| 69 | Controller schema downgrade incompatible | Versioned migrations/backup; compatible rollback policy | Old controller cannot silently read/write new schema incorrectly |
| 70 | Collected health stale, permission denied, unreachable | Unknown/stale state with timestamp and scope | No observation must never be rendered as healthy |
| 71 | Remote observation/data could contain secrets | Filter per collector/schema before transport/logging | Process/env/log collection cannot reveal configured sentinel |
| 72 | Unexpected unclassified failure | Preserve facts, stop dependent mutations, export diagnostics | Novel error code reaches OutcomeUnknown safely, not an infinite retry |


# Appendix B. Language and package acceptance cases

These are **proposed engineering gates, not tests executed during this research**. They define the outcomes a supported release must demonstrate before making corresponding compatibility claims. Run applicable cases against each supported evaluator, pinned Nixpkgs revision, target platform and composition-library version. Retain the fixture, source revision, expected outcome, actual outcome and diagnostic evidence.

A passing case may deliberately return an unsupported, incomplete or blocked result where that is the defined behaviour. It must preserve the project, explain the boundary and prevent an invalid or unverified deployment. A timeout or partial inspection is never equivalent to successful whole-system validation.

## B.1 Native semantics and package inventory

| ID | Case | Required outcome |
|---|---|---|
| B-01 | Two compatible list definitions | Show merged list and ownership; preserve order semantics |
| B-02 | Two incompatible scalar definitions at same priority | Block deployment with both known sources |
| B-03 | Default overridden by ordinary value | Explain winner; removing value restores default |
| B-04 | Equal-priority forces conflict | Show conflict; never invent an additional hidden priority |
| B-05 | False `mkIf` branch | Do not show effect as active; do not claim complete discarded-history provenance |
| B-06 | Imports depending on `config` | Native evaluation diagnostic and source access; no silent refactor |
| B-07 | Disabled module | Represent disabled relationship; do not present its effects as enabled |
| B-08 | Inline/generated module with no real path | Stable project identity and virtual location label |
| B-09 | Custom type merge | Native evaluator decides; unsupported generic editing is explicit |
| B-10 | Function/raw/deferred module option | Source-preserving opaque node or supported adapter |
| B-11 | Lazy value throws only when forced | Error isolated to requested inspection, invalid deployment blocked |
| B-12 | Infinite/expensive expression | Deadline/cancellation with prior valid project still available |
| B-13 | IFD during form rendering | Escalate to controlled evaluation job, not silent build |
| B-14 | Untracked required file in Git flake | Detect portability gap before deploy/export |
| B-15 | Legacy channel/impure input | Compatibility mode with recorded limitations |
| B-16 | Local path outside project | Require explicit captured dependency or fail portability check |
| B-17 | Imported flake requests trusted config | Explicit trust policy; no automatic privilege elevation |
| B-18 | Overlay changes unrelated package closure | Show evaluated impact and rebuild scope |
| B-19 | Same name/version, different variants | Keep distinct identities |
| B-20 | Multi-output package | Show selected and realized outputs separately |
| B-21 | Profile package differs from system package | Scope separation; no accidental replacement |
| B-22 | Package present only in an old generation | History/retention badge, not currently active |
| B-23 | Store object lacks deriver or metadata | Visible unknown provenance; no invented package mapping |
| B-24 | Package is service dependency only | Visible through the closure; show its known root/reference path and explicitly identify any missing owner provenance |
| B-25 | Package removal still referenced elsewhere | Explain remaining roots/definitions |
| B-26 | Missing output paths | Mark not built/not present; do not query as realized successfully |
| B-27 | User-defined attribute contains periods | Preserve path-segment identity and correct quoted Nix syntax |
| B-28 | Inspection would copy a secret or uncaptured source path | Redact, reject or use a documented safe projection; never copy confidential or unapproved data as an incidental rendering step |
| B-29 | Interpolation contains syntax-like user text | Keep Nix syntax and dependency context intact; use syntax-aware handling rather than text substitution |
| B-30 | Flake input cycle | Render cycle; delegate validity to Nix, no blanket DAG rejection |
| B-31 | Build graph queried before needed metadata exists | Report incomplete/unknown; fetch/build only under declared policy |
| B-32 | Native source changed outside canvas | Invalidate projection and rebase structural edit or refuse stale write |
| B-33 | Renderer upgraded, compiler unchanged | No generated-system change from UI-only update |
| B-34 | Canvas editor and controller unavailable | Exported entrypoints remain evaluatable and buildable with ordinary Nix and the documented pinned libraries and inputs |

## B.2 Native-Nix authoring, source preservation and compatibility

| ID | Case | Required outcome |
|---|---|---|
| B-35 | Open and save an unchanged project | No semantic change. Preserve unmanaged files byte for byte; keep the supported managed representation stable and retain comments according to the documented editing policy. |
| B-36 | Quoted keys containing dots, spaces or hyphens | Keep attribute paths as segment arrays. A single key such as listen.port must never silently become two nested keys. |
| B-37 | Literal text resembles Nix interpolation | Round-trip the literal value without executing or creating an interpolation. Use syntax-aware encoding rather than string substitution. |
| B-38 | An intentional interpolation references a package output | Preserve the expression and dependency context; do not replace it with a transient store-path string as the new source of truth. |
| B-39 | Quotes, backslashes, multiline text and Unicode in strings | Parse and emit the exact intended value, including whitespace-sensitive contents. Invalid syntax remains a diagnostic rather than a partially saved configuration. |
| B-40 | Integer outside JavaScript safe-number precision | A valid Nix integer such as 9007199254740993 survives editing and transport exactly; reject a representation that would round or truncate it. |
| B-41 | Float representation would lose required precision | Preserve a source representation or show an explicit limitation. Do not silently normalize a value through an unsuitable JSON or browser number conversion. |
| B-42 | Unset, explicit null, empty string, empty list and false | Each state remains independently representable where the option type permits it; deleting an assignment is not implemented by assigning a guessed empty value. |
| B-43 | Relative source path after moving a managed file | Preserve path resolution through a verified rewrite or block the move. Do not resolve the path relative to the controller working directory. |
| B-44 | Runtime data or secret path resembles a source path | Keep its intended runtime semantics and prevent accidental store copying, upload, inspection or disclosure during form rendering. |
| B-45 | Managed file contains an unsupported lambda, let, with or dynamic key | Retain the exact source and mark the affected region source-owned or blocked for structural editing. Never flatten it by substituting its current evaluated value. |
| B-46 | Handwritten import produces familiar-looking evaluated options | Do not infer edit ownership from the resulting shape. Route changes through the documented adoption process or a separate owned definition. |
| B-47 | Component display name changes | Stable instance, data and connection identities remain unchanged unless a deliberate rename/migration operation is requested. |
| B-48 | Duplicate stable IDs or dangling owned references | Reject the invalid authored structure with a precise location and preserve the last valid revision; do not silently create a replacement ID or redirect a connection. |
| B-49 | A supported schema is replaced by a newer or unknown contract version | Mark compatibility explicitly and require a tested migration before writing. Continue preserving and displaying the original source. |
| B-50 | Native module graph or provenance fields are unavailable | Use the declared compatibility fallback and mark coverage incomplete. Do not report an empty graph as proof that no modules or contributors exist. |
| B-51 | New inspection fails after an earlier successful inspection | Keep the earlier result only with its revision and stale status. A cached success must not authorise deployment of the new failing revision. |
| B-52 | Empty managed import changes revision or source-path metadata | Prefer exact derivation equality under identical evaluation inputs. Where source identity necessarily changes, enumerate the expected metadata-only difference and verify the relevant effective configuration and closure; unexplained behavioural differences block adoption. |
| B-53 | Same package selection is evaluated under different overlays or platforms | Cache keys and identities distinguish the contexts; the UI must not reuse another machine’s package result merely because its attribute name matches. |
| B-54 | Component removal leaves definitions supplied by another owner | Remove only the selected owner’s contribution, re-evaluate and explain the remaining effect. Do not claim that a still-required package or service has been removed. |

## B.3 Evidence required for a release claim

The test record should distinguish syntax preservation, evaluation success, realised build output and observed runtime behaviour. Assertions about the generated configuration should be checked using the real pinned Nix evaluator. Source-preservation fixtures need structural or byte-level checks appropriate to the ownership boundary. Package visibility fixtures need exact expected scope and output identities, including missing metadata and historical generations.

Native validation remains one gate in a larger deployment process. A successful option query or flake check does not establish that every machine has built, activated, booted or passed application health and data-recovery checks. These acceptance cases therefore complement the deployment, state and security gates in the main report.


# Appendix C. Visual editing and sharing acceptance cases

**Status: proposed implementation gates, not executed tests.** These cases define required behavior for the visual editor, package explorer, extensions, templates, and source ownership. They complement the Nix-language and operations matrices. Passing them would provide evidence for the specified support envelope; it would not prove the absence of every possible defect or unexpected system behavior.

| Case | Required result |
|---|---|
| Arbitrary handwritten module already configures a service | Show source/effective state; retain code; do not manufacture an editable adapter. |
| A UI-owned literal becomes a function in an external edit | Detect revision/shape change; show value if evaluable; require source editing/adaptation. |
| Same module file used on two machines | Preserve one source identity and two contextual evaluated instances. |
| Imported service module is disabled | Present it in source/options view without pretending the service runs. |
| Conflicting ordinary definitions | Report native conflict and provenance; no automatic `mkForce`. |
| Different apparent package versions coexist | Keep distinct store/derivation identities; no false global version conflict. |
| Package exists only as transitive dependency | Visible in closure inventory with why-present paths; no unsupported uninstall toggle. |
| Removing explicit package leaves a service referrer | Preview that it remains retained and show the remaining reason. |
| Old generations retain a package | Show roots/generations separately from the active system. |
| Store path has no derivation or friendly metadata | List an opaque object with exact identity and known references. |
| User lacks access to another user's profile | Mark scope unavailable; do not report a complete machine inventory. |
| Foreign package manager changes files | Mark external/unmanaged or adapter-observed; do not silently adopt them into Nix. |
| Very large closure or graph | Search/table access remains complete; graph is paged/focused with visible counts. |
| Connection types mismatch | Reject with compatible alternatives and an explanation. |
| Database connector lacks TLS/auth support requested | Block automatic binding; retain source/custom-adapter path. |
| A remote endpoint has no private route | Show incomplete route requirement; never open public access automatically. |
| Native evaluation succeeds but remote health check fails | Distinguish valid configuration from failed observed connectivity. |
| Singleton service instantiated twice | Explain resource collision; require supported isolation or remove duplicate. |
| Profile selector adds targets after a tag edit | Show full resolved changed-target set before deployment. |
| Template contains author's production identifiers | Import assistant separates parameters/requirements; publication excludes private bindings. |
| Template references missing component revision | Retain unresolved node and block dependent edits/deploy; do not substitute latest silently. |
| Upstream default changes after lock update | Effective diff reveals behavioral change even if local source is unchanged. |
| Component schema upgrade changes/renames field | Deterministic migration diff; do not drop unknown field. |
| Component modifies privileged/native configuration | Show trusted source and requested change; evaluate under controlled context. |
| Rich metadata includes script/unsafe markup | Render sanitized data; no plugin execution by default. |
| Human changes repository while a form is open | Optimistic-concurrency conflict; reread/re-evaluate prior to committing. |
| Two users move the same node | Resolve layout independently, without touching configuration. |
| Two users edit the same firewall setting | Require semantic conflict resolution; never last-writer-wins silently. |
| User deletes node from canvas | Clearly distinguish hide/remove configuration/erase data. |
| Rename would change a persistent identity | Show migration/state consequences rather than cosmetic rename only. |
| Unknown native option type | Source/expression editor or opaque inspect-only field with explicit status. |
| Empty/null/unset/inherited differ | Serialize exactly the selected semantic state. |
| Layout-only edit | Same native evaluated/build target; no deployment needed. |
| Export used without the app | Native evaluation/build works with pinned library and supplied external requirements. |
| Keyboard-only user creates a connection | Same semantic operation and validation as pointer dragging. |
| Screen-reader user inspects dependency reason | Navigable textual relationship and provenance view. |
| Stale cached runtime data | Timestamp and freshness displayed; no green current-state implication. |
| Clan exports/API version unsupported | Backend capability gate with native-code/export path; no internal JSON hacking. |
| New host architecture does not support selected package | Per-target failure before deployment; no silent target skipping. |
| Interrupted UI/import process | Existing committed native project stays usable; incomplete draft is identifiable. |


# Appendix D. Native primitives and adapter contract

The commands below identify useful upstream interfaces. They are not a one-shot installer or a tested implementation script. Resolve placeholders, detect supported flags and formats, and run under the appropriate read/evaluate/build/activation policy. Commands that evaluate a project can fetch inputs or encounter IFD; classify them accordingly.

| Purpose | Native interface | Adapter requirement |
|---|---|---|
| Parse source | nix-instantiate --parse FILE | Parsing is not semantic validation |
| Evaluate a selected value | nix eval --json TARGET | Query a bounded serialisable projection |
| Inspect module imports | Evaluate HOST.graph where exposed | Capability-gate field and schema |
| Inspect derivations | nix derivation show --recursive TARGET | Version-aware JSON; record incomplete derivation data |
| Enumerate realised closure | nix path-info --recursive --json STORE_PATH | Does not build missing outputs |
| Explain a dependency | nix why-depends ROOT DEPENDENCY | Reference path is not network communication |
| Query references/roots | nix-store --query with selected query | Preserve local-store scope and unknown deriver |
| Inspect profile | nix profile list --profile PROFILE | Support legacy and current formats separately |
| Inspect profile history | nix profile history --profile PROFILE | Top-level package history is not complete dependency history |
| Compare closures | nix store diff-closures BEFORE AFTER | Diagnostic surface; do not assume unversioned text is a stable API |
| Validate a flake | nix flake check | Explicit system builds and runtime tests remain necessary |
| Build a host | nix build the system.build.toplevel output | Snapshot sources and pin outputs before deploy |
| Activate or select boot | Tested nixos-rebuild / backend operation | Privileged, stateful, mode-specific operation |
| Observe units | Scoped systemd properties / journal queries | Sanitise output; keep freshness, permissions, and secrets in view |

Relevant native references: [S15], [S16], [S17], [S25], [S43], [S57], [S60].

## D.1 Required adapter outputs

Every adapter should return structured results rather than a generic success boolean:

- Exact input revision and capability profile.
- Output identity and source/evidence references.
- Completeness and freshness status.
- Known side effects and uncharacterised effects.
- Whether a result is authored, evaluated, realised, or observed.
- Recoverability and next permitted action.
- Stable error category and human explanation.
- Backend-native diagnostic details with secrets removed.
- Idempotency/receipt identity for mutations.
- Ownership and resource-claim information.

Unknown JSON fields should be preserved where safe and should never be silently interpreted as a newer supported operation. Unsupported flags, fields, and versions must fail capability negotiation before consequential action.

## D.2 Proposed initial operating policies

These are concrete defaults for a first local release, subject to later product decisions:

| Policy | Initial default |
|---|---|
| Configuration authority | Native project files |
| Access | Local administrative use; authenticated loopback or local socket |
| Remote exposure | Explicit configuration and separate review |
| New imported project | Observation first; no automatic trust elevation |
| Evaluation | Bounded isolated workers; IFD disabled in quick inspection |
| Component trust | Local/curated sources with exact pins |
| Automatic deployments | Disabled until scope-specific recovery gates pass |
| Unrecognised schema/type | Preserve source and mark unsupported editing |
| Unrecognised runtime state | Unknown/stale, never healthy by default |
| Data deletion | Separate explicit operation |
| Last-good retention | Pin during in-flight changes; retire only under explicit retention policy |
| Secret backend | One tested native integration initially; no plaintext in the graph |
| Fleet transport | One tested backend at a time per owned machine |
| Cloud provisioning | Reference-only until a provider adapter passes its gates |
| UI-only changes | No semantic write or deployment |
| External source edit | Invalidate stale drafts and re-evaluate |

Backup retention durations, recovery time objectives, and supported hardware combinations must be configured explicitly when enabling those features; the product must not fabricate a recovery guarantee from default numbers.


# Appendix E. Primary-source register

Sources were reviewed for this research on 15 December 2026. Versioned manuals and moving upstream branches are identified below. A source describing a capability is not evidence that the proposed software has implemented or tested it. Several entries intentionally refer to different sections of the same manual.

- **S01. [NixOS 26.11 release announcement](https://nixos.org/blog/announcements/2026/nixos-2611/)** — Release date and support window.
- **S02. [NixOS release notes](https://nixos.org/manual/nixos/stable/release-notes)** — Release-specific changes; version baseline.
- **S03. [NixOS Reproducible Builds](https://reproducible.nixos.org/)** — Pinned inputs do not remove all build nondeterminism.
- **S04. [Nix language reference](https://nix.dev/manual/nix/2.36/language/)** — Language semantics; reference version differs from the proposed packaged baseline.
- **S05. [Nix built-ins](https://nix.dev/manual/nix/2.36/language/builtins)** — tryEval, JSON conversion, and evaluation limitations.
- **S06. [Nix string context](https://nix.dev/manual/nix/2.36/language/string-context)** — Strings can carry store dependency context.
- **S07. [Import From Derivation](https://nix.dev/manual/nix/2.28/language/import-from-derivation.html)** — Builds during evaluation and the IFD control; documented historical reference.
- **S08. [NixOS manual: module definitions](https://nixos.org/manual/nixos/stable/)** — Native module merge priorities, conditions, and list ordering.
- **S09. [Nixpkgs module-system documentation](https://github.com/NixOS/nixpkgs/blob/master/doc/module-system/module-system.chapter.md)** — evalModules graph, arguments, classes; moving source.
- **S10. [Nixpkgs module-system implementation](https://github.com/NixOS/nixpkgs/blob/master/lib/modules.nix)** — Actual metadata/filtering; version-gate implementation details.
- **S11. [nix profile list](https://nix.dev/manual/nix/2.36/command-ref/new-cli/nix3-profile-list.html)** — Selected profile and package provenance.
- **S12. [nix profile history](https://nix.dev/manual/nix/2.36/command-ref/new-cli/nix3-profile-history.html)** — Top-level history versus dependency closure.
- **S13. [Nix profiles file layout](https://nix.dev/manual/nix/2.36/command-ref/files/profiles)** — Profile generations and manifest formats.
- **S14. [Nix derivations](https://nix.dev/manual/nix/2.24/language/derivations)** — Build specifications and named outputs; historical language reference.
- **S15. [nix-store query](https://nix.dev/manual/nix/2.25/command-ref/nix-store/query)** — References, roots, and unknown/absent derivation information.
- **S16. [nix why-depends](https://nix.dev/manual/nix/2.36/command-ref/new-cli/nix3-why-depends.html)** — Explanation of recorded store reference paths.
- **S17. [nix derivation show](https://nix.dev/manual/nix/2.36/command-ref/new-cli/nix3-derivation-show)** — Derivation JSON and build graph inspection.
- **S18. [React Flow accessibility](https://reactflow.dev/learn/advanced-use/accessibility)** — Canvas accessibility facilities.
- **S19. [React Flow performance](https://reactflow.dev/learn/advanced-use/performance)** — Rendering/state-management considerations.
- **S20. [NixOS option documentation generator](https://github.com/nixos/nixpkgs/blob/master/nixos/lib/make-options-doc/default.nix)** — Option documentation JSON; retrieved through indexed upstream source.
- **S21. [Nixpkgs option types](https://github.com/NixOS/nixpkgs/blob/master/lib/types.nix)** — Executable custom type/merge behaviour.
- **S22. [MyNixOS option editing](https://mynixos.com/help/nixos-options)** — Typed editors and raw-expression fallback.
- **S23. [systemd unit dependencies](https://www.freedesktop.org/software/systemd/man/latest/systemd.unit.html)** — Ordering is separate from requirements.
- **S24. [NixOS manual: system switching](https://nixos.org/manual/nixos/stable/)** — Activation and unit-handling semantics.
- **S25. [nix flake check](https://nix.dev/manual/nix/2.36/command-ref/new-cli/nix3-flake-check.html)** — Checks output shape and builds checks; not every target system.
- **S26. [deploy-rs](https://github.com/serokell/deploy-rs)** — Remote deployment and rollback precedent.
- **S27. [NixOS version/state metadata](https://github.com/NixOS/nixpkgs/blob/master/nixos/modules/misc/version.nix)** — StateVersion, module state revisions, and source revision metadata.
- **S28. [Home Manager installation modes](https://nix-community.github.io/home-manager/installation.html)** — Standalone and system-integrated user environments.
- **S29. [nix-darwin](https://github.com/nix-darwin/nix-darwin)** — Separate macOS configuration scope.
- **S30. [devenv basics](https://devenv.sh/basics/)** — Development environment composition.
- **S31. [nixos-anywhere quickstart](https://nix-community.github.io/nixos-anywhere/quickstart.html)** — Remote installation prerequisites and hardware preparation.
- **S32. [Disko reference](https://github.com/nix-community/disko/blob/master/docs/reference.md)** — Disk-operation modes and recursive option-documentation limitation.
- **S33. [sops-nix](https://github.com/Mic92/sops-nix)** — Secret delivery, permissions, and backend-specific limitations.
- **S34. [Nix configuration reference](https://nix.dev/manual/nix/2.36/command-ref/conf-file.html)** — Evaluation, sandbox, trust, and daemon configuration.
- **S35. [Thymis external repository security](https://thymis.io/en/docs/external-projects/external-repositories)** — Extension code executes with controller privileges.
- **S36. [Clan: library architecture decision](https://clan.lol/docs/26.05/decisions/02-clan-as-library)** — Internal inventory ownership and frontend/library separation.
- **S37. [Clan exports](https://clan.lol/docs/26.05/guides/services/exports)** — Experimental cross-machine/service exports.
- **S38. [Clan 26.05 release notes](https://clan.lol/docs/26.05/releases/26-05)** — Version compatibility and boot/live sequencing.
- **S39. [Clan with native nixos-rebuild](https://clan.lol/docs/26.05/guides/nixos-rebuild)** — Vars and build-host prerequisites for native deployment.
- **S40. [OpenTofu plan](https://opentofu.org/docs/cli/commands/plan/)** — External-resource planning boundary.
- **S41. [OpenTofu state locking](https://opentofu.org/docs/language/state/locking/)** — Provider-state concurrency handling.
- **S42. [Nix flake reference](https://nix.dev/manual/nix/2.36/command-ref/new-cli/nix3-flake.html)** — Input/lock composition; experimental interface status.
- **S43. [nix path-info](https://nix.dev/manual/nix/2.36/command-ref/new-cli/nix3-path-info.html)** — Realised closure data, missing objects, and JSON versioning.
- **S44. [MyNixOS releases](https://mynixos.com/help/release)** — Native Nix and lockfile exports.
- **S45. [MyNixOS imports](https://mynixos.com/help/imports)** — Composition across configuration units.
- **S46. [Thymis upstream](https://github.com/Thymis-io/thymis)** — Existing NixOS fleet/device management.
- **S47. [NixoScope](https://github.com/giomf/NixoScope)** — Native module graph visualisation and unknown modules.
- **S48. [nix-tree](https://github.com/utdemir/nix-tree)** — Dependency-graph exploration precedent.
- **S49. [nix-du](https://github.com/symphorien/nix-du)** — GC-root visualisation and storage-accounting caveats.
- **S50. [nix-inspect](https://github.com/bluskript/nix-inspect)** — Evaluated-value inspection precedent.
- **S51. [rnix-parser](https://github.com/NixOS/rnix-parser)** — Nix parser candidate.
- **S52. [NixOS VM integration tests](https://nix.dev/tutorials/nixos/integration-testing-using-virtual-machines.html)** — Multi-machine integration-test framework.
- **S53. [NixOS manual: activation scripts](https://nixos.org/manual/nixos/stable/)** — Dry-activation snippet behaviour.
- **S54. [nixd](https://github.com/nix-community/nixd)** — Language-server and option assistance.
- **S55. [Modular Services contributor guidance](https://github.com/NixOS/nixpkgs/blob/master/nixos/README-modular-services.md)** — Maturity, tests, and finalPackage binding.
- **S56. [NixOS manual: Modular Services](https://nixos.org/manual/nixos/stable/)** — Named native service submodules; development status.
- **S57. [nix-instantiate reference](https://nix.dev/manual/nix/2.35/command-ref/nix-instantiate.html)** — Parsing, strict evaluation, and nontermination caveat.
- **S58. [Nix best practices](https://nix.dev/guides/best-practices.html)** — Explicit dependencies and ambient-input pitfalls.
- **S59. [Nix garbage collection](https://nix.dev/manual/nix/2.36/package-management/garbage-collection)** — Profile retention and collection semantics.
- **S60. [nix store diff-closures](https://nix.dev/manual/nix/2.31/command-ref/new-cli/nix3-store-diff-closures)** — Closure change diagnostics; historical CLI reference.
- **S61. [Railway project canvas](https://docs.railway.com/projects)** — Usability inspiration for environments and service cards.
- **S62. [Railway services](https://docs.railway.com/services)** — Staged change-review interaction.
- **S63. [PostgreSQL upgrade documentation](https://www.postgresql.org/docs/current/pgupgrade.html)** — Application-specific major-version migration.
- **S64. [Colmena parallelism](https://colmena.cli.rs/unstable/features/parallelism.html)** — Alternative fleet deployment reference; unstable docs.
- **S65. [Clan age vars backend](https://clan.lol/docs/26.05/guides/vars/age/age-backend)** — Secret delivery lifecycle phases.
- **S66. [Clan service schema](https://clan.lol/docs/26.05/reference/options/clan_service)** — Roles, interfaces, cardinality, and output modules.
- **S67. [Thymis project repository](https://thymis.io/en/docs/reference/concepts/project-repository)** — JSON-owned generated-Nix architecture comparison.

[S01]: https://nixos.org/blog/announcements/2026/nixos-2611/ "NixOS 26.11 release announcement"
[S02]: https://nixos.org/manual/nixos/stable/release-notes "NixOS release notes"
[S03]: https://reproducible.nixos.org/ "NixOS Reproducible Builds"
[S04]: https://nix.dev/manual/nix/2.36/language/ "Nix language reference"
[S05]: https://nix.dev/manual/nix/2.36/language/builtins "Nix built-ins"
[S06]: https://nix.dev/manual/nix/2.36/language/string-context "Nix string context"
[S07]: https://nix.dev/manual/nix/2.28/language/import-from-derivation.html "Import From Derivation"
[S08]: https://nixos.org/manual/nixos/stable/ "NixOS manual: module definitions"
[S09]: https://github.com/NixOS/nixpkgs/blob/master/doc/module-system/module-system.chapter.md "Nixpkgs module-system documentation"
[S10]: https://github.com/NixOS/nixpkgs/blob/master/lib/modules.nix "Nixpkgs module-system implementation"
[S11]: https://nix.dev/manual/nix/2.36/command-ref/new-cli/nix3-profile-list.html "nix profile list"
[S12]: https://nix.dev/manual/nix/2.36/command-ref/new-cli/nix3-profile-history.html "nix profile history"
[S13]: https://nix.dev/manual/nix/2.36/command-ref/files/profiles "Nix profiles file layout"
[S14]: https://nix.dev/manual/nix/2.24/language/derivations "Nix derivations"
[S15]: https://nix.dev/manual/nix/2.25/command-ref/nix-store/query "nix-store query"
[S16]: https://nix.dev/manual/nix/2.36/command-ref/new-cli/nix3-why-depends.html "nix why-depends"
[S17]: https://nix.dev/manual/nix/2.36/command-ref/new-cli/nix3-derivation-show "nix derivation show"
[S18]: https://reactflow.dev/learn/advanced-use/accessibility "React Flow accessibility"
[S19]: https://reactflow.dev/learn/advanced-use/performance "React Flow performance"
[S20]: https://github.com/nixos/nixpkgs/blob/master/nixos/lib/make-options-doc/default.nix "NixOS option documentation generator"
[S21]: https://github.com/NixOS/nixpkgs/blob/master/lib/types.nix "Nixpkgs option types"
[S22]: https://mynixos.com/help/nixos-options "MyNixOS option editing"
[S23]: https://www.freedesktop.org/software/systemd/man/latest/systemd.unit.html "systemd unit dependencies"
[S24]: https://nixos.org/manual/nixos/stable/ "NixOS manual: system switching"
[S25]: https://nix.dev/manual/nix/2.36/command-ref/new-cli/nix3-flake-check.html "nix flake check"
[S26]: https://github.com/serokell/deploy-rs "deploy-rs"
[S27]: https://github.com/NixOS/nixpkgs/blob/master/nixos/modules/misc/version.nix "NixOS version/state metadata"
[S28]: https://nix-community.github.io/home-manager/installation.html "Home Manager installation modes"
[S29]: https://github.com/nix-darwin/nix-darwin "nix-darwin"
[S30]: https://devenv.sh/basics/ "devenv basics"
[S31]: https://nix-community.github.io/nixos-anywhere/quickstart.html "nixos-anywhere quickstart"
[S32]: https://github.com/nix-community/disko/blob/master/docs/reference.md "Disko reference"
[S33]: https://github.com/Mic92/sops-nix "sops-nix"
[S34]: https://nix.dev/manual/nix/2.36/command-ref/conf-file.html "Nix configuration reference"
[S35]: https://thymis.io/en/docs/external-projects/external-repositories "Thymis external repository security"
[S36]: https://clan.lol/docs/26.05/decisions/02-clan-as-library "Clan: library architecture decision"
[S37]: https://clan.lol/docs/26.05/guides/services/exports "Clan exports"
[S38]: https://clan.lol/docs/26.05/releases/26-05 "Clan 26.05 release notes"
[S39]: https://clan.lol/docs/26.05/guides/nixos-rebuild "Clan with native nixos-rebuild"
[S40]: https://opentofu.org/docs/cli/commands/plan/ "OpenTofu plan"
[S41]: https://opentofu.org/docs/language/state/locking/ "OpenTofu state locking"
[S42]: https://nix.dev/manual/nix/2.36/command-ref/new-cli/nix3-flake.html "Nix flake reference"
[S43]: https://nix.dev/manual/nix/2.36/command-ref/new-cli/nix3-path-info.html "nix path-info"
[S44]: https://mynixos.com/help/release "MyNixOS releases"
[S45]: https://mynixos.com/help/imports "MyNixOS imports"
[S46]: https://github.com/Thymis-io/thymis "Thymis upstream"
[S47]: https://github.com/giomf/NixoScope "NixoScope"
[S48]: https://github.com/utdemir/nix-tree "nix-tree"
[S49]: https://github.com/symphorien/nix-du "nix-du"
[S50]: https://github.com/bluskript/nix-inspect "nix-inspect"
[S51]: https://github.com/NixOS/rnix-parser "rnix-parser"
[S52]: https://nix.dev/tutorials/nixos/integration-testing-using-virtual-machines.html "NixOS VM integration tests"
[S53]: https://nixos.org/manual/nixos/stable/ "NixOS manual: activation scripts"
[S54]: https://github.com/nix-community/nixd "nixd"
[S55]: https://github.com/NixOS/nixpkgs/blob/master/nixos/README-modular-services.md "Modular Services contributor guidance"
[S56]: https://nixos.org/manual/nixos/stable/ "NixOS manual: Modular Services"
[S57]: https://nix.dev/manual/nix/2.35/command-ref/nix-instantiate.html "nix-instantiate reference"
[S58]: https://nix.dev/guides/best-practices.html "Nix best practices"
[S59]: https://nix.dev/manual/nix/2.36/package-management/garbage-collection "Nix garbage collection"
[S60]: https://nix.dev/manual/nix/2.31/command-ref/new-cli/nix3-store-diff-closures "nix store diff-closures"
[S61]: https://docs.railway.com/projects "Railway project canvas"
[S62]: https://docs.railway.com/services "Railway services"
[S63]: https://www.postgresql.org/docs/current/pgupgrade.html "PostgreSQL upgrade documentation"
[S64]: https://colmena.cli.rs/unstable/features/parallelism.html "Colmena parallelism"
[S65]: https://clan.lol/docs/26.05/guides/vars/age/age-backend "Clan age vars backend"
[S66]: https://clan.lol/docs/26.05/reference/options/clan_service "Clan service schema"
[S67]: https://thymis.io/en/docs/reference/concepts/project-repository "Thymis project repository"
