/**
 * Build the project.
 *
 * The project runs from source with no build step — Node 26 executes
 * TypeScript natively. But a build is still worth having, for two reasons:
 *
 *  - It PROVES the sources are emit-clean, which the typecheck alone does
 *    not: `tsc --noEmit` never resolves the emitted import specifiers.
 *  - It produces the distributable: plain JavaScript with type
 *    declarations, which is what a packager or an installer wants.
 *
 * The build also copies the web assets, so the built server serves the
 * same page as the source one.
 */

import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';

const root = process.cwd();
const dist = resolve(root, 'dist');

console.log('[build] cleaning dist');
rmSync(dist, { recursive: true, force: true });

console.log('[build] compiling TypeScript');
execFileSync(
  resolve(root, 'node_modules/.bin/tsc'),
  ['-p', 'tsconfig.build.json'],
  { stdio: 'inherit', cwd: root },
);

console.log('[build] copying the web assets');
const webSource = resolve(root, 'packages/web/src');
const webTarget = resolve(dist, 'web/src');
mkdirSync(webTarget, { recursive: true });
for (const file of ['index.html', 'style.css', 'app.js']) {
  cpSync(resolve(webSource, file), resolve(webTarget, file));
}

console.log('[build] done');
console.log(`[build] output in ${dist}`);
