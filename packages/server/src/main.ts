/**
 * Server entry point.
 *
 * Usage:
 *   node packages/server/src/main.ts [--root <dir>] [--port <n>] [--attr <name>]
 */

import { resolve } from 'node:path';
import { startServer } from './api.ts';

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) return undefined;
  return process.argv[index + 1];
}

const root = resolve(arg('root') ?? process.cwd());
const port = Number(arg('port') ?? 8477);
const attribute = arg('attr') ?? 'nixosConfigurations.host';

const server = await startServer({ root, port, attribute });

console.log(`[nixcanvas] API listening on http://127.0.0.1:${server.port}`);
console.log(`[nixcanvas] project: ${root} (${attribute})`);

const shutdown = async (): Promise<void> => {
  console.log('\n[nixcanvas] shutting down');
  await server.close();
  process.exit(0);
};

process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
