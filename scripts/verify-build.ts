/**
 * Verify the BUILD.
 *
 * A build that compiles is not the same as a build that WORKS. The
 * emitted JavaScript resolves its imports differently from the source, and
 * the web assets have to be found. So this starts the BUILT server and
 * checks that it actually serves the API and the page.
 *
 * This is the check that would catch a broken import rewrite, which the
 * typecheck cannot.
 */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const root = process.cwd();
const distServer = resolve(root, 'dist/server/src/main.js');

if (!existsSync(distServer)) {
  console.error('[verify] the build output is missing. Run `npm run build`.');
  process.exit(1);
}

const port = 8600 + Math.floor(Math.random() * 300);
const child = spawn(
  process.execPath,
  [distServer, '--root', resolve(root, 'fixtures'), '--port', String(port)],
  { stdio: ['ignore', 'pipe', 'pipe'], cwd: root },
);

let output = '';
child.stdout.on('data', (d: Buffer) => {
  output += d.toString();
});
child.stderr.on('data', (d: Buffer) => {
  output += d.toString();
});

let failed = false;

function check(name: string, ok: boolean, detail = ''): void {
  if (ok) {
    console.log(`  ✓ ${name}`);
  } else {
    failed = true;
    console.error(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

try {
  // Wait for the server to come up.
  let up = false;
  for (let i = 0; i < 60; i += 1) {
    await sleep(500);
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/token`);
      if (res.ok) {
        up = true;
        break;
      }
    } catch {
      // Not up yet.
    }
  }

  if (!up) {
    console.error('[verify] the built server did not start.');
    console.error(output);
    process.exit(1);
  }

  console.log('[verify] the built server started');

  // The token endpoint.
  const tokenRes = await fetch(`http://127.0.0.1:${port}/api/token`);
  const tokenBody = (await tokenRes.json()) as { token?: string };
  check('the token endpoint answers', Boolean(tokenBody.token));

  // The page.
  const pageRes = await fetch(`http://127.0.0.1:${port}/`);
  const page = await pageRes.text();
  check(
    'the page is served',
    pageRes.status === 200 && page.includes('NixCanvas'),
  );

  // The static assets.
  const cssRes = await fetch(`http://127.0.0.1:${port}/style.css`);
  check('the stylesheet is served', cssRes.status === 200);

  // The API, with the token.
  const apiRes = await fetch(`http://127.0.0.1:${port}/api/packages`, {
    headers: { 'x-nixcanvas-token': tokenBody.token ?? '' },
  });
  const apiBody = (await apiRes.json()) as {
    packages?: unknown[];
    outcome?: { kind: string };
  };
  check(
    'the package inventory is served',
    apiRes.status === 200 && Array.isArray(apiBody.packages),
  );

  // The EVALUATION is only checked where there is a Nix to evaluate with.
  // The build job runs on plain Ubuntu, which has none: the adapter
  // reports the absence honestly rather than pretending. The Nix job
  // checks the evaluation itself.
  if (process.env.NC_SKIP_EVAL !== '1') {
    check(
      'the evaluation produced a real answer',
      apiBody.outcome?.kind === 'known',
      `outcome was ${apiBody.outcome?.kind}`,
    );
  } else {
    console.log(
      '  – the evaluation is not checked here (no Nix on this runner); ' +
        'the Nix job checks it.',
    );
  }

  // The API, WITHOUT the token: the authentication must still hold.
  const noToken = await fetch(`http://127.0.0.1:${port}/api/packages`);
  check(
    'the API refuses a request with no token',
    noToken.status === 401,
    `status was ${noToken.status}`,
  );
} finally {
  child.kill('SIGTERM');
  await sleep(300);
  child.kill('SIGKILL');
}

if (failed) {
  console.error('\n[verify] the build did not work.');
  process.exit(1);
}
console.log('\n[verify] the build works.');
