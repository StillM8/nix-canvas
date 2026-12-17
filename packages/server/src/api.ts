/**
 * The NixCanvas HTTP API.
 *
 * Every endpoint returns a STRUCTURED outcome rather than a bare value, so
 * the client can always distinguish "here is the answer" from "we do not
 * know" from "the query failed". The report is emphatic about this:
 * "Unknown must never become an implicit success" (executive decision).
 */

import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import type {
  AttrPath,
  CapabilityReport,
  Outcome,
  ProjectRef,
} from '@nixcanvas/protocol';

import {
  inspectGenerations,
  inspectModuleGraph,
  inspectOption,
  inspectPackages,
  inspectProject,
  probeCapabilities,
  readConfigScopes,
  readCurrentGeneration,
  readLocalStore,
  observeServiceActivation,
  observeUnits,
  readToplevelGraph,
  readNetworkView,
  buildAndDiff,
  completePath,
  readCommandResult,
  listEditableOptions,
  readExternalScope,
  readReferrerChains,
  readFleetView,
  readGitHistory,
  planDeployment,
  readBuildClosure,
  readHistoricalGenerations,
  readProfileScope,
  readSecurityView,
  readStorageView,
  readWorkingTree,
} from '@nixcanvas/adapter';
import { resolveNix, run } from '@nixcanvas/adapter';
import { JobJournal } from './journal.ts';
import { checkRequest, loadOrCreateToken } from './auth.ts';
import {
  layoutIsOutsideProject,
  readLayout,
  setNodePosition,
  writeLayout,
  type LayoutState,
} from './layout.ts';
import { serveStatic, defaultWebRoot } from './static.ts';
import {
  applyPlan,
  planChanges,
  type ChangePlan,
  type PlannedEdit,
} from './planner.ts';

export interface ServerOptions {
  /** Directory the server runs in; the project is resolved relative to it. */
  root: string;
  /** Flake attribute to inspect, e.g. nixosConfigurations.host. */
  attribute?: string;
  /** Port to listen on. 0 picks a free port. */
  port?: number;
  /** Where to keep the job journal. */
  journalPath?: string;
  /** Timeout for Nix invocations. */
  timeoutMs?: number;
  /** Directory holding the web client assets. */
  webRoot?: string;
  /**
   * Whether requests must carry the controller token.
   *
   * It is on by default. The report treats the controller and the
   * privileged executor as different permissions (§9.2), and a
   * configuration editor with no authentication is not a safe thing to
   * expose even on loopback.
   */
  requireAuth?: boolean;
  /** Where the token file lives. */
  tokenPath?: string;
}

export interface NixCanvasServer {
  /** The underlying HTTP server. */
  server: ReturnType<typeof createServer>;
  /** The job journal. */
  journal: JobJournal;
  /** The port actually bound. */
  port: number;
  close(): Promise<void>;
}

interface Cached {
  value: unknown;
  at: number;
  revision?: string;
}

/**
 * Start the API server.
 *
 * The project path is resolved relative to `root` and must exist. We do
 * not accept an arbitrary path from the client: the server is a local
 * administrative tool, and letting the browser choose what to inspect
 * would be an arbitrary-file-read primitive.
 */
export async function startServer(
  opts: ServerOptions,
): Promise<NixCanvasServer> {
  const root = resolve(opts.root);

  // The project root must be reachable from where Nix runs, and Nix must
  // actually be there. When either is not the case, every evaluation would
  // fail with a confusing error. This is checked once, at startup, and
  // reported plainly — the report's rule that "no observation must never
  // be rendered as healthy" applies to the controller too.
  //
  // The NIX is resolved the same way the adapter resolves it, not by
  // taking the bare name from PATH. On a host with no Nix of its own —
  // which is the whole point of the container — the only route is the
  // project's own wrapper, and a bare `nix` would report that Nix is
  // missing when it is perfectly reachable.
  const rootCheck = await run(resolveNix(), ['path-info', '--all'], {
    cwd: root,
    timeoutMs: 60_000,
    // The store listing is thousands of lines, and a truncated buffer
    // makes the command fail — which would be reported as "Nix could not
    // be reached" when Nix is perfectly reachable.
    maxBuffer: 64 * 1024 * 1024,
  });
  if (!rootCheck.ok) {
    const detail = rootCheck.stderr.split('\n')[0] ?? 'unknown error';
    if (/No such file|chdir/i.test(detail)) {
      console.warn(
        `[nixcanvas] The project root ${root} is not reachable from where ` +
          'Nix runs. Every evaluation will fail. Point the server at a ' +
          'directory the Nix environment can see.',
      );
    } else {
      console.warn(
        `[nixcanvas] Nix could not be reached: ${detail}. The inspector ` +
          'will report the absence rather than an empty result.',
      );
    }
  }
  const attribute = opts.attribute ?? 'nixosConfigurations.host';
  const journalPath =
    opts.journalPath ?? resolve(root, '.nixcanvas/journal.sqlite');
  const journal = new JobJournal({ path: journalPath });

  // The controller token. It is generated on first run and written with
  // owner-only permissions.
  const token = loadOrCreateToken({ tokenPath: opts.tokenPath });
  const requireAuth = opts.requireAuth !== false;

  // A job left running by a previous controller has an UNCERTAIN outcome.
  const recovered = journal.markInterruptedAsUnknown();
  if (recovered > 0) {
    console.warn(
      `[nixcanvas] ${recovered} job(s) were interrupted by a restart and are marked unknown.`,
    );
  }

  const project: ProjectRef = { path: root, attribute };
  const inspectOpts = {
    project,
    cwd: root,
    timeoutMs: opts.timeoutMs ?? 180_000,
  };

  // Capability detection is cheap-ish but not free, and its result only
  // changes when the Nix installation changes. Cache it briefly.
  let capabilityCache: { report: CapabilityReport; at: number } | null = null;

  const cache = new Map<string, Cached>();
  const CACHE_TTL_MS = 5_000;

  /**
   * Plans awaiting approval.
   *
   * A plan is held here until it is applied by digest, or until the
   * process ends. It holds the exact proposed content, so the apply is
   * deterministic and the digest is meaningful.
   */
  const plans = new Map<string, ChangePlan>();

  /**
   * In-flight requests, keyed by cache key.
   *
   * Every inspection spawns a Nix process, which is expensive. Without
   * coalescing, twenty browsers opening the same view at once would spawn
   * twenty evaluators and the last one to finish would win. With it, they
   * share ONE evaluation and all get the same answer — which is also the
   * honest answer, because they asked the same question of the same
   * revision.
   */
  const inFlight = new Map<string, Promise<unknown>>();

  async function cached<T>(key: string, compute: () => Promise<T>): Promise<T> {
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
      return hit.value as T;
    }

    const running = inFlight.get(key);
    if (running) {
      return running as Promise<T>;
    }

    const promise = compute()
      .then((value) => {
        cache.set(key, { value, at: Date.now() });
        return value;
      })
      .finally(() => {
        inFlight.delete(key);
      });

    inFlight.set(key, promise);
    return promise;
  }

  let boundPort = opts.port ?? 0;
  const server = createServer((req, res) => {
    // The origin of the request, for the cross-origin check.
    const host = req.headers.host ?? '127.0.0.1';
    const ownOrigin = `http://${host}`;

    const requestPath: string = (req.url ?? '/').split('?')[0] ?? '/';
    // The token endpoint and the static assets are exempt from the token
    // check. The browser cannot send a token on the INITIAL page load, so
    // the page itself must be reachable; and it cannot obtain a token
    // without fetching the token endpoint first.
    //
    // Both are still subject to the ORIGIN check, so a cross-origin page
    // can neither read the token nor load the application.
    const isStatic =
      requestPath === '/' ||
      requestPath === '/index.html' ||
      requestPath.endsWith('.js') ||
      requestPath.endsWith('.ts') ||
      requestPath.endsWith('.css');
    const needsToken = requireAuth && requestPath !== '/api/token' && !isStatic;

    const auth = checkRequest(
      {
        method: req.method,
        headers: req.headers as Record<string, string | string[] | undefined>,
        url: req.url,
      },
      {
        token: token.value,
        required: needsToken,
        // The server's own origin, plus the loopback spellings a browser
        // may use.
        allowedOrigins: [
          ownOrigin,
          `http://127.0.0.1:${boundPort}`,
          `http://localhost:${boundPort}`,
        ],
        ownOrigin,
      },
    );
    if (!auth.ok) {
      sendJson(res, auth.status, {
        kind: 'error',
        category: 'permission-denied',
        message: auth.message,
        evidence: 'derived',
        completeness: 'error',
      });
      return;
    }

    handle(req, res).catch((err: unknown) => {
      // A malformed request URI is a CLIENT error, not a server error. The
      // URL parser throws before any routing happens, so it must not be
      // reported as a 500.
      const isUriProblem =
        err instanceof URIError ||
        /URI malformed|Invalid URL|decodeURIComponent/i.test(
          err instanceof Error ? err.message : String(err),
        );
      sendJson(res, isUriProblem ? 400 : 500, {
        kind: 'error',
        category: isUriProblem ? 'parse-failed' : 'internal',
        message: err instanceof Error ? err.message : String(err),
        evidence: 'derived',
        completeness: 'error',
      });
    });
  });

  async function handle(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname;

    // --- the controller token ---------------------------------------------
    // The browser reads the token from here so the user never has to
    // paste it. The route is same-origin only: a cross-origin page cannot
    // read it, because the origin check above already refused it.
    if (path === '/api/token') {
      sendJson(res, 200, { token: token.value });
      return;
    }

    // --- health ----------------------------------------------------------
    if (path === '/api/health') {
      let caps = null;
      try {
        const report = await getCapabilities();
        caps = report.capabilities;
      } catch {
        caps = null;
      }
      sendJson(res, 200, { ok: true, nix: caps });
      return;
    }

    // --- capabilities ----------------------------------------------------
    if (path === '/api/capabilities') {
      const report = await getCapabilities();
      sendJson(res, 200, report);
      return;
    }

    // --- project ---------------------------------------------------------
    if (path === '/api/project') {
      const outcome = await cached('project', () =>
        inspectProject(inspectOpts),
      );

      // The file the editor may change, when there is one. This is
      // discovered, not assumed: the project must actually contain a
      // configuration file, and the server must be pointed at it.
      const editableFile = await findEditableFile(root);

      sendJson(res, 200, {
        path: root,
        attribute,
        systems: outcome.kind === 'known' ? outcome.value.systems : [],
        editableFile,
        outcome,
      });
      return;
    }

    // --- modules ---------------------------------------------------------
    if (path === '/api/modules') {
      const outcome = await cached('modules', () =>
        inspectModuleGraph(inspectOpts),
      );
      sendJson(res, 200, {
        graph: outcome.kind === 'known' ? outcome.value : [],
        outcome,
      });
      return;
    }

    // --- packages --------------------------------------------------------
    // The SCOPES are returned separately, because there is no single
    // universal "installed packages" list (report §6.1). A scope that
    // could not be read carries the reason, so it is never mistaken for
    // a scope with no packages.
    if (path === '/api/packages') {
      const outcome = await cached('packages', () =>
        inspectPackages(inspectOpts),
      );
      const scopeResults = await cached('scopes', () =>
        readConfigScopes({
          cwd: root,
          attribute: attribute ?? 'nixosConfigurations.host',
          timeoutMs: opts.timeoutMs,
        }),
      );

      // The historical generations are a separate scope, read from the
      // profiles rather than from the configuration.
      const historical = await cached('historical', () =>
        readHistoricalGenerations({
          cwd: root,
          attribute: attribute ?? 'nixosConfigurations.host',
          timeoutMs: opts.timeoutMs,
        }),
      );

      sendJson(res, 200, {
        packages: outcome.kind === 'known' ? outcome.value.packages : [],
        scopes: outcome.kind === 'known' ? outcome.value.scopes : [],
        // The scope breakdown, with its own reasons.
        scopeDetails: scopeResults,
        // The historical generations scope.
        historical,
        outcome,
      });
      return;
    }

    // --- the store --------------------------------------------------------
    if (path === '/api/store') {
      const generation = await cached('generation', () =>
        readCurrentGeneration({
          cwd: root,
          attribute: attribute ?? 'nixosConfigurations.host',
          timeoutMs: opts.timeoutMs,
        }),
      );
      const store = await cached('store', () =>
        readLocalStore({
          cwd: root,
          attribute: attribute ?? 'nixosConfigurations.host',
          timeoutMs: opts.timeoutMs,
        }),
      );

      sendJson(res, 200, {
        generation,
        objects: store.kind === 'known' ? store.value : [],
        outcome: store,
      });
      return;
    }

    // --- generations -----------------------------------------------------
    if (path === '/api/generations') {
      const outcome = await cached('generations', () =>
        inspectGenerations(inspectOpts),
      );
      sendJson(res, 200, {
        generations: outcome.kind === 'known' ? outcome.value : [],
        outcome,
      });
      return;
    }

    // --- the command bar ---------------------------------------------------
    // One option, by path. The path is a JSON array of SEGMENTS, because
    // a segment may contain a dot (report B-36).
    if (path.startsWith('/api/command/')) {
      const raw = decodeURIComponent(path.slice('/api/command/'.length));
      let segments: string[];
      try {
        const parsed: unknown = JSON.parse(raw);
        if (
          !Array.isArray(parsed) ||
          !parsed.every((s) => typeof s === 'string')
        ) {
          throw new Error('expected a JSON array of strings');
        }
        segments = parsed as string[];
      } catch {
        sendJson(res, 400, {
          kind: 'error',
          category: 'parse-failed',
          message:
            'The option path must be a JSON array of segments, e.g. ' +
            '["networking","hostName"].',
          evidence: 'derived',
          completeness: 'error',
        });
        return;
      }

      const outcome = await cached(`command:${JSON.stringify(segments)}`, () =>
        readCommandResult(
          {
            cwd: root,
            attribute: attribute ?? 'nixosConfigurations.host',
            timeoutMs: opts.timeoutMs,
          },
          segments,
        ),
      );
      sendJson(res, 200, { outcome });
      return;
    }

    // --- the completions ---------------------------------------------------
    if (path.startsWith('/api/complete/')) {
      const raw = decodeURIComponent(path.slice('/api/complete/'.length));
      let segments: string[];
      try {
        const parsed: unknown = JSON.parse(raw);
        if (
          !Array.isArray(parsed) ||
          !parsed.every((s) => typeof s === 'string')
        ) {
          throw new Error('expected a JSON array of strings');
        }
        segments = parsed as string[];
      } catch {
        sendJson(res, 400, {
          kind: 'error',
          category: 'parse-failed',
          message: 'The path must be a JSON array of segments.',
          evidence: 'derived',
          completeness: 'error',
        });
        return;
      }

      const outcome = await cached(`complete:${JSON.stringify(segments)}`, () =>
        completePath(
          {
            cwd: root,
            attribute: attribute ?? 'nixosConfigurations.host',
            timeoutMs: opts.timeoutMs,
          },
          segments,
        ),
      );
      sendJson(res, 200, { outcome });
      return;
    }

    // --- the editable options ---------------------------------------------
    // The options the editor MAY write, with their declared types. The
    // list is derived from the project, not hard-coded, and an option the
    // editor cannot write is listed with the reason rather than hidden.
    if (path === '/api/options-editable') {
      const outcome = await cached('editable-options', () =>
        listEditableOptions({
          cwd: root,
          attribute: attribute ?? 'nixosConfigurations.host',
          timeoutMs: opts.timeoutMs,
        }),
      );
      sendJson(res, 200, {
        outcome,
        options: outcome.kind === 'known' ? outcome.value.options : [],
      });
      return;
    }

    // --- a single option -------------------------------------------------
    // The path is a JSON array of segments, so a segment containing a dot
    // survives the round trip intact (report B-36).
    if (path.startsWith('/api/options/')) {
      const raw = decodeURIComponent(path.slice('/api/options/'.length));
      let segments: AttrPath;
      try {
        const parsed: unknown = JSON.parse(raw);
        if (
          !Array.isArray(parsed) ||
          !parsed.every((s) => typeof s === 'string')
        ) {
          throw new Error('expected a JSON array of strings');
        }
        segments = parsed as AttrPath;
      } catch {
        sendJson(res, 400, {
          kind: 'error',
          category: 'parse-failed',
          message:
            'The option path must be a JSON array of segments, e.g. ' +
            '["networking","hostName"].',
          evidence: 'derived',
          completeness: 'error',
        });
        return;
      }

      // Option inspections are the most repeated query and the most
      // expensive, so they are cached and coalesced like the others. The
      // cache key is the segment path, so two different options never
      // share an answer.
      const cacheKey = `option:${JSON.stringify(segments)}`;
      const outcome = await cached(cacheKey, () =>
        inspectOption(inspectOpts, segments),
      );
      sendJson(res, 200, {
        option: outcome.kind === 'known' ? outcome.value : null,
        outcome,
      });
      return;
    }

    // --- the hash of a file ----------------------------------------------
    // The client needs the current hash of a file before it can plan an
    // edit against it. Serving it from here guarantees that the hash the
    // client uses is the one the server will validate against, so the two
    // can never disagree.
    if (path === '/api/file-hash') {
      const file = url.searchParams.get('file');
      if (!file) {
        sendJson(res, 400, {
          kind: 'error',
          category: 'parse-failed',
          message: 'Expected a "file" query parameter.',
          evidence: 'derived',
          completeness: 'error',
        });
        return;
      }
      // The path must stay inside the project root.
      const resolved = resolve(root, file);
      if (!resolved.startsWith(resolve(root))) {
        sendJson(res, 403, {
          kind: 'error',
          category: 'permission-denied',
          message: 'That file is outside the project.',
          evidence: 'derived',
          completeness: 'error',
        });
        return;
      }
      try {
        const { readFile } = await import('node:fs/promises');
        const content = await readFile(resolved, 'utf8');
        const { contentHash } = await import('@nixcanvas/adapter');
        sendJson(res, 200, { file, hash: contentHash(content) });
      } catch (err) {
        sendJson(res, 404, {
          kind: 'error',
          category: 'not-found',
          message: `Could not read ${file}.`,
          detail: err instanceof Error ? err.message : String(err),
          evidence: 'derived',
          completeness: 'error',
        });
      }
      return;
    }

    // --- change planning (Gate 2) ----------------------------------------
    // A plan is NEVER applied implicitly. The client asks for a plan,
    // shows it to the user, and then applies it by quoting the plan's
    // digest. That is the mechanism behind the report's "reviewable
    // change set" requirement (§7.3) and its plan-digest binding (§9.2).
    if (path === '/api/plan') {
      const body = (await readJsonBody(req)) as {
        edits?: PlannedEdit[];
      } | null;
      if (!body || !Array.isArray(body.edits)) {
        sendJson(res, 400, {
          kind: 'error',
          category: 'parse-failed',
          message: 'Expected a body of the shape {"edits": [...]}.',
          evidence: 'derived',
          completeness: 'error',
        });
        return;
      }

      const plan = await planChanges({ root, edits: body.edits });
      // The plan is kept so it can be applied by digest.
      plans.set(plan.digest, plan);
      sendJson(res, 200, plan);
      return;
    }

    if (path === '/api/apply') {
      const body = (await readJsonBody(req)) as {
        digest?: string;
        planId?: string;
      } | null;
      const digest = body?.digest;
      if (!digest) {
        sendJson(res, 400, {
          kind: 'error',
          category: 'parse-failed',
          message: 'Expected a body of the shape {"digest": "..."}.',
          evidence: 'derived',
          completeness: 'error',
        });
        return;
      }

      const plan = plans.get(digest);
      if (!plan) {
        sendJson(res, 404, {
          kind: 'error',
          category: 'not-found',
          message:
            'No plan with that digest. Plan changes again and review the ' +
            'new plan before applying it.',
          evidence: 'derived',
          completeness: 'error',
        });
        return;
      }

      const result = await applyPlan({ root, plan, expectedDigest: digest });
      if (result.kind === 'rejected') {
        // The plan is spent: it must not be applied a second time.
        plans.delete(digest);
        sendJson(res, 409, {
          kind: 'error',
          category:
            result.category === 'stale' ? 'evaluation-failed' : 'internal',
          message: result.reason,
          detail: result.detail,
          evidence: 'derived',
          completeness: 'error',
        });
        return;
      }

      plans.delete(digest);
      sendJson(res, 200, result);
      return;
    }

    // --- the network view --------------------------------------------------
    if (path === '/api/network') {
      const outcome = await cached('network', () =>
        readNetworkView({
          cwd: root,
          attribute: attribute ?? 'nixosConfigurations.host',
          timeoutMs: opts.timeoutMs,
        }),
      );
      sendJson(res, 200, {
        outcome,
        interfaces: outcome.kind === 'known' ? outcome.value.interfaces : [],
        listeners: outcome.kind === 'known' ? outcome.value.listeners : [],
        policies: outcome.kind === 'known' ? outcome.value.policies : [],
        limits: outcome.kind === 'known' ? outcome.value.limits : [],
      });
      return;
    }

    // --- the security view -------------------------------------------------
    if (path === '/api/security') {
      const outcome = await cached('security', () =>
        readSecurityView({
          cwd: root,
          attribute: attribute ?? 'nixosConfigurations.host',
          timeoutMs: opts.timeoutMs,
        }),
      );
      sendJson(res, 200, {
        outcome,
        identities: outcome.kind === 'known' ? outcome.value.identities : [],
        grants: outcome.kind === 'known' ? outcome.value.grants : [],
        secrets: outcome.kind === 'known' ? outcome.value.secrets : [],
        limits: outcome.kind === 'known' ? outcome.value.limits : [],
      });
      return;
    }

    // --- the storage view --------------------------------------------------
    if (path === '/api/storage') {
      const outcome = await cached('storage', () =>
        readStorageView({
          cwd: root,
          attribute: attribute ?? 'nixosConfigurations.host',
          timeoutMs: opts.timeoutMs,
        }),
      );
      sendJson(res, 200, {
        outcome,
        volumes: outcome.kind === 'known' ? outcome.value.volumes : [],
        devices: outcome.kind === 'known' ? outcome.value.devices : [],
        dataDirs: outcome.kind === 'known' ? outcome.value.dataDirs : [],
        limits: outcome.kind === 'known' ? outcome.value.limits : [],
      });
      return;
    }

    // --- the deployment build ---------------------------------------------
    // Building the target and computing what changed is the unprivileged
    // half of a deployment. It produces the evidence the report asks for
    // in step 6, without touching the running system.
    if (path === '/api/deploy/build') {
      const body = (await readJsonBody(req)) as {
        previousGeneration?: string;
        allowBuild?: boolean;
      } | null;
      const outcome = await buildAndDiff({
        root,
        attribute: attribute ?? 'nixosConfigurations.host',
        timeoutMs: opts.timeoutMs,
        allowBuild: body?.allowBuild !== false,
      });
      sendJson(res, 200, { outcome });
      return;
    }

    // --- the imperative profiles scope -------------------------------------
    // Packages installed through profile commands. Kept separate from
    // the system packages: no flake declares them.
    if (path === '/api/scopes/profile') {
      const outcome = await cached('profile-scope', () =>
        readProfileScope({ cwd: root, timeoutMs: opts.timeoutMs }),
      );
      sendJson(res, 200, { outcome });
      return;
    }

    // --- the build closure scope -------------------------------------------
    // What the build NEEDED, which is not the same as what the realised
    // system needs at runtime.
    if (path === '/api/scopes/build-closure') {
      const body = (await readJsonBody(req)) as { storePath?: string } | null;
      if (!body?.storePath) {
        sendJson(res, 400, {
          kind: 'error',
          category: 'parse-failed',
          message: 'Expected {"storePath": "/nix/store/..."}.',
          evidence: 'derived',
          completeness: 'error',
        });
        return;
      }
      const outcome = await cached(`build-closure:${body.storePath}`, () =>
        readBuildClosure({
          cwd: root,
          storePath: body.storePath as string,
          timeoutMs: opts.timeoutMs,
        }),
      );
      sendJson(res, 200, { outcome });
      return;
    }

    // --- the referrer chains -----------------------------------------------
    // nix-tree's `w`: which paths in the closure reference this one, and
    // the chain from the root down to it.
    if (path === '/api/referrers') {
      const body = (await readJsonBody(req)) as {
        root?: string;
        dependency?: string;
        maxChains?: number;
      } | null;
      if (!body?.root || !body.dependency) {
        sendJson(res, 400, {
          kind: 'error',
          category: 'parse-failed',
          message:
            'Expected {"root": "/nix/store/...", "dependency": ' +
            '"/nix/store/..."}.',
          evidence: 'derived',
          completeness: 'error',
        });
        return;
      }
      const outcome = await readReferrerChains(
        {
          cwd: root,
          root: body.root,
          timeoutMs: opts.timeoutMs,
          maxChains: body.maxChains ?? 20,
        },
        body.dependency,
      );
      sendJson(res, 200, { outcome });
      return;
    }

    // --- the external installations scope ----------------------------------
    // These are installed by OTHER managers, so the scope says where an
    // edit to each would belong rather than offering to edit them.
    if (path === '/api/external') {
      const outcome = await cached('external', () =>
        readExternalScope({ timeoutMs: 20_000 }),
      );
      sendJson(res, 200, {
        outcome,
        managers: outcome.kind === 'known' ? outcome.value.managers : [],
      });
      return;
    }

    // --- the fleet view ----------------------------------------------------
    // The fleet is read from the flake's own outputs. No fleet tool is
    // required: Clan is an optional adapter, and its inventory format is
    // internal, so it is not read here.
    if (path === '/api/fleet') {
      const outcome = await cached('fleet', () =>
        readFleetView({ cwd: root, timeoutMs: opts.timeoutMs }),
      );
      sendJson(res, 200, {
        outcome,
        machines: outcome.kind === 'known' ? outcome.value.machines : [],
        roles: outcome.kind === 'known' ? outcome.value.roles : [],
        tags: outcome.kind === 'known' ? outcome.value.tags : [],
        limits: outcome.kind === 'known' ? outcome.value.limits : [],
      });
      return;
    }

    // --- the deployment plan ---------------------------------------------
    // Planning is SAFE: it describes what would happen and binds the
    // description to a digest. It performs no privileged action, so the
    // controller that draws the canvas can build a plan for a human to
    // review.
    if (path === '/api/deploy/plan') {
      const body = (await readJsonBody(req)) as {
        revision?: string;
        sourceHashes?: Record<string, string>;
        host?: string;
        configuration?: string;
        system?: string;
        changedOptions?: string[];
        knownFailures?: string[];
      } | null;

      if (!body?.revision || !body.host) {
        sendJson(res, 400, {
          kind: 'error',
          category: 'parse-failed',
          message:
            'Expected {"revision": "...", "host": "...", "sourceHashes": {...}}.',
          evidence: 'derived',
          completeness: 'error',
        });
        return;
      }

      const plan = planDeployment({
        revision: body.revision,
        sourceHashes: body.sourceHashes ?? {},
        target: {
          host: body.host,
          configuration: body.configuration ?? 'host',
          system: body.system ?? 'x86_64-linux',
        },
        changedOptions: body.changedOptions,
        knownFailures: body.knownFailures,
      });

      sendJson(res, 200, { plan });
      return;
    }

    // --- the layout ------------------------------------------------------
    // The layout is PURELY VISUAL: it records where nodes are drawn. It
    // lives outside the evaluated project, so moving a node cannot change
    // the built system (report §5.1, B-33).
    if (path === '/api/layout') {
      const layout = readLayout({ root });
      const check = layoutIsOutsideProject({ root });
      sendJson(res, 200, {
        layout,
        // Whether the layout can be stored safely. When it cannot, the UI
        // says so instead of writing a file that would change the build.
        storable: check.ok,
        reason: check.ok ? undefined : check.reason,
      });
      return;
    }

    if (path === '/api/layout/positions' && req.method === 'POST') {
      // The whole set of positions at once. A drag fires one request at
      // the END of the drag, not one per mouse move.
      const body = (await readJsonBody(req)) as {
        positions?: Record<string, { x: number; y: number }>;
      } | null;

      const positions = body?.positions;
      if (!positions || typeof positions !== 'object') {
        sendJson(res, 400, {
          kind: 'error',
          category: 'parse-failed',
          message: 'Expected {"positions": {"node-id": {"x": 0, "y": 0}}}.',
          evidence: 'derived',
          completeness: 'error',
        });
        return;
      }

      const layout = readLayout({ root });
      layout.positions = positions as typeof layout.positions;
      const written = writeLayout({ root }, layout);
      if (!written.ok) {
        sendJson(res, 500, {
          kind: 'error',
          category: 'internal',
          message: written.reason,
          evidence: 'derived',
          completeness: 'error',
        });
        return;
      }
      sendJson(res, 200, { layout });
      return;
    }

    if (path === '/api/layout/position' && req.method === 'POST') {
      const body = (await readJsonBody(req)) as {
        nodeId?: string;
        x?: number;
        y?: number;
      } | null;
      if (
        !body?.nodeId ||
        typeof body.x !== 'number' ||
        typeof body.y !== 'number'
      ) {
        sendJson(res, 400, {
          kind: 'error',
          category: 'parse-failed',
          message: 'Expected {"nodeId": "...", "x": 0, "y": 0}.',
          evidence: 'derived',
          completeness: 'error',
        });
        return;
      }
      const layout = setNodePosition({ root }, body.nodeId, body.x, body.y);
      sendJson(res, 200, { layout });
      return;
    }

    // --- the change and history view ---------------------------------------
    // The source diff comes from git, the rollout state from the job
    // journal. When the project is not a git repository, that is reported
    // as an explicit unknown rather than as an empty history.
    if (path === '/api/history') {
      const [history, tree] = await Promise.all([
        readGitHistory({ cwd: root, repo: root, timeoutMs: 30_000 }),
        readWorkingTree({ cwd: root, repo: root, timeoutMs: 30_000 }),
      ]);

      sendJson(res, 200, {
        history,
        tree,
        // The rollout state: the jobs the controller has run.
        jobs: journal.list(50),
      });
      return;
    }

    // --- the build graph ---------------------------------------------------
    // The derivation graph of the system's toplevel: what a rebuild would
    // actually build. Reading it is evaluation, not a build.
    if (path === '/api/build') {
      const outcome = await cached('build', () =>
        readToplevelGraph({
          cwd: root,
          attribute: attribute ?? 'nixosConfigurations.host',
          timeoutMs: opts.timeoutMs,
        }),
      );
      sendJson(res, 200, {
        outcome,
        nodes: outcome.kind === 'known' ? outcome.value.graph.nodes : [],
        formatVersion:
          outcome.kind === 'known'
            ? outcome.value.graph.formatVersion
            : undefined,
      });
      return;
    }

    // --- runtime observation ----------------------------------------------
    // The runtime view reads the HOST's systemd, not the container's: the
    // container has no systemd. The two are different machines, and the
    // response says which one was observed.
    if (path === '/api/runtime') {
      const units = url.searchParams.get('units');
      const unitList = units
        ? units
            .split(',')
            .map((u) => u.trim())
            .filter((u) => u !== '')
        : undefined;

      const outcome = await observeUnits(unitList, { timeoutMs: 15_000 });
      const activation = await observeServiceActivation(unitList ?? [], {
        timeoutMs: 15_000,
      });

      sendJson(res, 200, {
        observation: outcome,
        services: activation.services,
      });
      return;
    }

    // --- jobs ------------------------------------------------------------
    if (path.startsWith('/api/jobs/')) {
      const id = path.slice('/api/jobs/'.length);
      const job = journal.get(id);
      if (!job) {
        sendJson(res, 404, {
          kind: 'error',
          category: 'not-found',
          message: `No job with id ${id}`,
          evidence: 'derived',
          completeness: 'error',
        });
        return;
      }
      sendJson(res, 200, job);
      return;
    }

    if (path === '/api/jobs') {
      sendJson(res, 200, { jobs: journal.list(50) });
      return;
    }

    // --- the web UI ------------------------------------------------------
    if (
      path === '/' ||
      path === '/index.html' ||
      path.endsWith('.ts') ||
      path.endsWith('.js') ||
      path.endsWith('.css')
    ) {
      const served = await serveStatic(
        { root: opts.webRoot ?? defaultWebRoot() },
        path,
        res,
      );
      if (served) return;
    }

    sendJson(res, 404, {
      kind: 'error',
      category: 'not-found',
      message: `No route for ${path}`,
      evidence: 'derived',
      completeness: 'error',
    });
  }

  async function getCapabilities(): Promise<CapabilityReport> {
    if (capabilityCache && Date.now() - capabilityCache.at < 30_000) {
      return capabilityCache.report;
    }
    const report = await probeCapabilities({ cwd: root, timeoutMs: 60_000 });
    capabilityCache = { report, at: Date.now() };
    return report;
  }

  const port = await new Promise<number>((resolvePort) => {
    server.listen(opts.port ?? 0, '127.0.0.1', () => {
      const address = server.address();
      resolvePort(typeof address === 'object' && address ? address.port : 0);
    });
  });
  boundPort = port;

  return {
    server,
    journal,
    port,
    async close() {
      await new Promise<void>((done) => server.close(() => done()));
      journal.close();
    },
  };
}

/**
 * Find the configuration file the editor may change.
 *
 * The file must actually exist and be inside the project. When there is
 * no such file, the editor reports that editing is unavailable rather
 * than guessing.
 */
async function findEditableFile(root: string): Promise<string | null> {
  const { existsSync } = await import('node:fs');
  const candidates = [
    'configuration.nix',
    'hosts/home/configuration.nix',
    'configuration/default.nix',
  ];
  for (const candidate of candidates) {
    const resolved = resolve(root, candidate);
    if (!resolved.startsWith(resolve(root))) continue;
    if (existsSync(resolved)) return candidate;
  }
  return null;
}

/** Read and parse a JSON request body, with a size limit. */
async function readJsonBody(
  req: IncomingMessage,
  limitBytes = 4 * 1024 * 1024,
): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = chunk as Buffer;
    size += buf.length;
    if (size > limitBytes) {
      throw new Error('the request body is too large');
    }
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (text.trim() === '') return null;
  return JSON.parse(text);
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(payload);
}

export type { Outcome };
