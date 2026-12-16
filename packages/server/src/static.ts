/**
 * Static asset serving for the web UI.
 *
 * The web client is written in TypeScript and run in the browser, so the
 * server transpiles it on the fly using Node's built-in type stripping.
 * That keeps the whole project build-free: there is no bundler, no
 * transpile step, and no node_modules to keep in sync for the UI.
 */

import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { extname, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripTypeScriptTypes } from 'node:module';
import type { ServerResponse } from 'node:http';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

export interface StaticOptions {
  /** Directory containing index.html and the other client assets. */
  root: string;
}

/**
 * Serve a file from the web directory.
 *
 * Returns false when the path does not resolve to a readable file, so the
 * caller can fall through to its own 404 handling.
 */
export async function serveStatic(
  opts: StaticOptions,
  urlPath: string,
  res: ServerResponse,
): Promise<boolean> {
  const relative = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  const target = resolve(opts.root, relative);

  // Never serve outside the web root.
  if (!target.startsWith(resolve(opts.root))) {
    return false;
  }
  if (!existsSync(target)) {
    return false;
  }

  const ext = extname(target);
  const source = await readFile(target, 'utf8');

  if (ext === '.ts') {
    const js = stripTypeScriptTypes(source, { mode: 'strip' });
    res.writeHead(200, {
      'content-type': MIME['.js'] ?? 'text/javascript; charset=utf-8',
      'cache-control': 'no-store',
    });
    res.end(js);
    return true;
  }

  res.writeHead(200, {
    'content-type': MIME[ext] ?? 'application/octet-stream',
    'cache-control': 'no-store',
  });
  res.end(source);
  return true;
}

/**
 * The default location of the web assets.
 *
 * The assets live in the SOURCE tree when the server runs from source, and
 * in the BUILD tree when it runs from `dist/`. Both are checked, so the
 * built server serves the same page as the source one.
 */
export function defaultWebRoot(): string {
  // `import.meta.url` must be decoded: the project path contains a space,
  // and `new URL(...).pathname` leaves it percent-encoded.
  const here = dirname(fileURLToPath(import.meta.url));

  const candidates = [
    // From source: packages/server/src -> packages/web/src
    resolve(here, '../../web/src'),
    // From a build: dist/server/src -> the web assets, which are copied
    // into the build tree.
    resolve(here, '../../../web/src'),
    resolve(here, '../../web'),
  ];

  for (const candidate of candidates) {
    if (existsSync(resolve(candidate, 'index.html'))) return candidate;
  }
  // Fall back to the source location, so the error message names a real
  // path rather than a guess.
  return candidates[0] as string;
}
