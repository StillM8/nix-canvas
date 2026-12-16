/**
 * Server tests.
 *
 * The API tests run against a REAL Nix (through the container), because the
 * point of the server is to expose real evaluation results honestly.
 *
 * The journal tests are pure and need no Nix.
 */

import assert from 'node:assert/strict';
import { test, before, after } from 'node:test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';

import { startServer, type NixCanvasServer } from '../src/api.ts';
import { JobJournal } from '../src/journal.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.resolve(HERE, '../../../fixtures');

let server: NixCanvasServer;
let base: string;

before(async () => {
  const journalDir = mkdtempSync(path.join(tmpdir(), 'nixcanvas-journal-'));
  server = await startServer({
    root: FIXTURES,
    port: 0,
    journalPath: path.join(journalDir, 'journal.sqlite'),
  });
  base = `http://127.0.0.1:${server.port}`;
});

after(async () => {
  await server.close();
});

/**
 * Read the controller token, the way the browser does.
 */
let cachedToken: string | null = null;
async function controllerToken(): Promise<string | null> {
  if (cachedToken !== null) return cachedToken;
  const res = await fetch(`${base}/api/token`);
  if (!res.ok) return null;
  const body = (await res.json()) as { token?: string };
  cachedToken = body.token ?? null;
  return cachedToken;
}

/**
 * Fetch with the controller token.
 *
 * The server requires one on every request except the token endpoint
 * itself, so the test client must authenticate like the browser does.
 */
async function get(pathname: string): Promise<{
  status: number;
  body: Record<string, unknown>;
}> {
  const token = await controllerToken();
  const res = await fetch(`${base}${pathname}`, {
    headers: token ? { 'x-nixcanvas-token': token } : {},
  });
  return {
    status: res.status,
    body: (await res.json()) as Record<string, unknown>,
  };
}

test('health reports the pinned Nix version', async () => {
  const { status, body } = await get('/api/health');
  assert.equal(status, 200);
  assert.equal(body.ok, true);
  const nix = body.nix as { version: string; jsonEval: boolean };
  assert.equal(nix.version, '2.35.6');
  assert.ok(nix.jsonEval, 'nix eval --json must be available');
});

test('capabilities are detected, not assumed', async () => {
  const { body } = await get('/api/capabilities');
  const caps = (body.capabilities ?? body) as {
    version: string;
    nixCommand: boolean;
    flakes: boolean;
    pathInfoJsonFormats: number[];
  };
  assert.equal(caps.version, '2.35.6');
  assert.ok(caps.nixCommand);
  assert.ok(caps.flakes);
  assert.ok(
    caps.pathInfoJsonFormats.includes(2),
    'the adapter must detect --json-format 2 support',
  );
});

test('the project endpoint reports the evaluated systems', async () => {
  const { body } = await get('/api/project');
  assert.equal(body.attribute, 'nixosConfigurations.host');
  assert.deepEqual(body.systems, ['host']);
  const outcome = body.outcome as { kind: string };
  assert.equal(outcome.kind, 'known');
});

test('the module graph is served with its outcome', async () => {
  const { body } = await get('/api/modules');
  const graph = body.graph as Array<{
    key: string;
    file: string;
    disabled: boolean;
  }>;
  assert.ok(graph.length > 100, `expected many modules, got ${graph.length}`);
  const outcome = body.outcome as { kind: string };
  assert.equal(outcome.kind, 'known');
});

test('the package inventory is served and scoped', async () => {
  const { body } = await get('/api/packages');
  const packages = body.packages as Array<{ name: string; scope: string }>;
  assert.ok(packages.length > 0);
  assert.ok(packages.every((p) => p.scope === 'system-packages'));
});

test('an option is served with its value and definitions', async () => {
  const { body } = await get(
    `/api/options/${encodeURIComponent(JSON.stringify(['networking', 'hostName']))}`,
  );
  const option = body.option as {
    value: { kind: string; value?: unknown };
    definitions: Array<{ file: string }>;
    type: string;
  };
  assert.equal(option.value.kind, 'scalar');
  assert.equal(option.value.value, 'nixcanvas-fixture');
  assert.ok(option.type.length > 0);
  assert.ok(option.definitions.length > 0);
  assert.ok(
    option.definitions.some((d) => d.file.endsWith('configuration.nix')),
    'the definition must be attributed to the real source file',
  );
});

test('an option path with a dotted segment survives the round trip', async () => {
  const { body } = await get(
    `/api/options/${encodeURIComponent(
      JSON.stringify(['services', 'nginx', 'virtualHosts', 'demo.local']),
    )}`,
  );
  const outcome = body.outcome as { kind: string };
  assert.equal(outcome.kind, 'known', JSON.stringify(body).slice(0, 300));
  const option = body.option as { value: { kind: string } };
  assert.equal(option.value.kind, 'set');
});

test('a missing option returns a structured not-found outcome', async () => {
  const { body } = await get(
    `/api/options/${encodeURIComponent(JSON.stringify(['no', 'such', 'option']))}`,
  );
  const outcome = body.outcome as {
    kind: string;
    category: string;
    message: string;
  };
  assert.equal(outcome.kind, 'error');
  assert.equal(outcome.category, 'not-found');
  assert.ok(outcome.message.length > 0);
});

test('a malformed option path is rejected with a clear message', async () => {
  const { status, body } = await get('/api/options/not-json');
  assert.equal(status, 400);
  const outcome = body as { kind: string; message: string };
  assert.equal(outcome.kind, 'error');
  assert.match(outcome.message, /JSON array/);
});

test('an unknown route returns a structured not-found outcome', async () => {
  const { status, body } = await get('/api/nope');
  assert.equal(status, 404);
  const outcome = body as { kind: string; category: string };
  assert.equal(outcome.kind, 'error');
  assert.equal(outcome.category, 'not-found');
});

test('a malformed URI is a client error, not a server error', async () => {
  // A malformed percent-encoding makes the URL parser throw. That is a
  // bad REQUEST, so it must not be reported as a 500.
  const token = await controllerToken();
  const res = await fetch(`${base}/api/options/%ZZ`, {
    headers: token ? { 'x-nixcanvas-token': token } : {},
  });
  assert.equal(res.status, 400);
  const body = (await res.json()) as { kind: string; category: string };
  assert.equal(body.kind, 'error');
  assert.equal(body.category, 'parse-failed');
});

test('concurrent identical requests share one evaluation', async () => {
  // Twenty browsers opening the same option must not spawn twenty Nix
  // processes. The requests are coalesced, so the wall time stays close to
  // a single evaluation.
  const url = `${base}/api/options/${encodeURIComponent(
    JSON.stringify(['networking', 'hostName']),
  )}`;

  const started = Date.now();
  const token = await controllerToken();
  const responses = await Promise.all(
    Array.from({ length: 20 }, () =>
      fetch(url, {
        headers: token ? { 'x-nixcanvas-token': token } : {},
      }).then((r) => r.json()),
    ),
  );
  const elapsed = Date.now() - started;

  for (const body of responses as Array<{ outcome: { kind: string } }>) {
    assert.equal(body.outcome.kind, 'known');
  }

  // A single evaluation of this fixture takes ~1-2s. Twenty serial
  // evaluations would take far longer than this budget.
  assert.ok(
    elapsed < 8000,
    `20 concurrent identical requests took ${elapsed}ms; they were not coalesced`,
  );
});

test('a change can be planned and applied through the API', async () => {
  // The fixture is edited for real, so a copy is used.
  const { mkdtemp, copyFile, readFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const pathMod = await import('node:path');

  const dir = await mkdtemp(pathMod.join(tmpdir(), 'nixcanvas-api-edit-'));
  await copyFile(
    pathMod.join(FIXTURES, 'configuration.nix'),
    pathMod.join(dir, 'configuration.nix'),
  );

  // A server over the copy.
  const { startServer } = await import('../src/api.ts');
  const editServer = await startServer({
    root: dir,
    port: 0,
    journalPath: pathMod.join(dir, 'journal.sqlite'),
  });

  try {
    const { contentHash } = await import('@nixcanvas/adapter');
    const file = pathMod.join(dir, 'configuration.nix');
    const original = await readFile(file, 'utf8');

    // 1. Plan.
    const token = await fetch(`http://127.0.0.1:${editServer.port}/api/token`)
      .then((r) => r.json() as Promise<{ token: string }>)
      .then((b) => b.token);
    const planRes = await fetch(
      `http://127.0.0.1:${editServer.port}/api/plan`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-nixcanvas-token': token,
        },
        body: JSON.stringify({
          edits: [
            {
              file: 'configuration.nix',
              path: ['networking', 'hostName'],
              value: { kind: 'string', value: 'planned-host' },
              expectedHash: contentHash(original),
            },
          ],
        }),
      },
    );
    assert.equal(planRes.status, 200);
    const plan = (await planRes.json()) as {
      digest: string;
      applicable: boolean;
      changes: Array<{ diff: string[]; content?: string }>;
    };
    assert.equal(plan.applicable, true);
    assert.ok(plan.digest);
    assert.ok(plan.changes[0]?.content?.includes('"planned-host"'));

    // Planning must NOT have written anything.
    assert.equal(await readFile(file, 'utf8'), original);

    // 2. Apply, quoting the digest.
    const applyRes = await fetch(
      `http://127.0.0.1:${editServer.port}/api/apply`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-nixcanvas-token': token,
        },
        body: JSON.stringify({ digest: plan.digest }),
      },
    );
    assert.equal(applyRes.status, 200);
    const applied = (await applyRes.json()) as {
      kind: string;
      files: string[];
    };
    assert.equal(applied.kind, 'applied');
    assert.deepEqual(applied.files, ['configuration.nix']);

    const written = await readFile(file, 'utf8');
    assert.ok(written.includes('networking.hostName = "planned-host";'));
    // The rest of the file must be untouched.
    assert.ok(written.includes('time.timeZone = "Asia/Karachi";'));

    // 3. The same plan cannot be applied twice.
    const again = await fetch(`http://127.0.0.1:${editServer.port}/api/apply`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-nixcanvas-token': token,
      },
      body: JSON.stringify({ digest: plan.digest }),
    });
    assert.equal(again.status, 404, 'a spent plan must not be reusable');
  } finally {
    await editServer.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('a plan request with a malformed body is rejected', async () => {
  const token = await controllerToken();
  const res = await fetch(`${base}/api/plan`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { 'x-nixcanvas-token': token } : {}),
    },
    body: JSON.stringify({ notEdits: true }),
  });
  assert.equal(res.status, 400);
  const body = (await res.json()) as { kind: string };
  assert.equal(body.kind, 'error');
});

test('the web client is served', async () => {
  const token = await controllerToken();
  const res = await fetch(`${base}/`, {
    headers: token ? { 'x-nixcanvas-token': token } : {},
  });
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /NixCanvas/);
  assert.match(html, /app\.js/);
});

// ---------------------------------------------------------------- journal

test('the job journal records phase transitions', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'nixcanvas-jt-'));
  const journal = new JobJournal({ path: path.join(dir, 'j.sqlite') });
  try {
    const job = journal.create('inspect', 'digest-1', 'rev-1');
    assert.equal(job.phase, 'queued');

    journal.setPhase(job.id, 'running');
    assert.equal(journal.get(job.id)?.phase, 'running');

    journal.setPhase(job.id, 'succeeded', { result: { packages: 3 } });
    const done = journal.get(job.id);
    assert.equal(done?.phase, 'succeeded');
    assert.deepEqual(done?.result, { packages: 3 });
    assert.ok(done?.finishedAt, 'a finished job must record when it finished');
  } finally {
    journal.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the journal survives a restart', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'nixcanvas-jt2-'));
  const dbPath = path.join(dir, 'j.sqlite');
  try {
    const first = new JobJournal({ path: dbPath });
    const job = first.create('build');
    first.setPhase(job.id, 'running');
    first.close();

    const second = new JobJournal({ path: dbPath });
    assert.equal(second.get(job.id)?.phase, 'running');
    // A job left running by a dead controller has an UNCERTAIN outcome,
    // not a failure and not a success.
    assert.equal(second.findUncertain().length, 1);
    assert.equal(second.markInterruptedAsUnknown(), 1);
    assert.equal(second.get(job.id)?.phase, 'unknown');
    second.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a failed job records its error category', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'nixcanvas-jt3-'));
  const journal = new JobJournal({ path: path.join(dir, 'j.sqlite') });
  try {
    const job = journal.create('deploy');
    journal.setPhase(job.id, 'failed', {
      error: { category: 'evaluation-failed', message: 'boom' },
    });
    const failed = journal.get(job.id);
    assert.equal(failed?.phase, 'failed');
    assert.equal(failed?.error?.category, 'evaluation-failed');
    assert.equal(failed?.error?.message, 'boom');
  } finally {
    journal.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
