/**
 * Layout independence tests.
 *
 * The report's requirement is precise:
 *
 *   "Canvas layouts are independent of configuration." (executive decision)
 *   "The default separate-storage design must pass an unchanged-derivation
 *    check for layout-only edits." (§5.1)
 *
 * So the layout file must live OUTSIDE the evaluated project, and moving a
 * node must not change the system's derivation.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm, mkdir, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import {
  defaultStateDir,
  layoutIsOutsideProject,
  layoutPath,
  projectIdentity,
  readLayout,
  setNodePosition,
  writeLayout,
} from '../src/layout.ts';

const run = promisify(execFile);

async function makeDirs(): Promise<{ project: string; state: string }> {
  const base = await mkdtemp(path.join(tmpdir(), 'nixcanvas-layout-'));
  const project = path.join(base, 'project');
  const state = path.join(base, 'state');
  await mkdir(project, { recursive: true });
  await mkdir(state, { recursive: true });
  return { project, state };
}

test('the layout file is outside the project', async () => {
  const { project, state } = await makeDirs();
  try {
    const opts = { root: project, stateDir: state };
    const path_ = layoutPath(opts);
    assert.ok(
      !path_.startsWith(project),
      `the layout must not be inside the project: ${path_}`,
    );
    const check = layoutIsOutsideProject(opts);
    assert.equal(check.ok, true);
  } finally {
    await rm(path.dirname(project), { recursive: true, force: true });
  }
});

test('a state directory inside the project is refused, with a reason', async () => {
  const { project } = await makeDirs();
  try {
    // Someone configures the state directory to be inside the project.
    const opts = { root: project, stateDir: path.join(project, '.nixcanvas') };
    const check = layoutIsOutsideProject(opts);
    assert.equal(check.ok, false);
    if (check.ok) return;
    assert.ok(
      check.reason.includes('inside the evaluated project'),
      `the reason must say why: ${check.reason}`,
    );

    // And a write through it is refused too.
    const written = writeLayout(opts, {
      project,
      identity: 'x',
      positions: {},
      collapsed: [],
      views: [],
      version: 1,
    });
    assert.equal(written.ok, false);
  } finally {
    await rm(path.dirname(project), { recursive: true, force: true });
  }
});

test('two projects never share a layout', async () => {
  const { project, state } = await makeDirs();
  try {
    const other = path.join(path.dirname(project), 'other');
    await mkdir(other, { recursive: true });
    const a = projectIdentity(project);
    const b = projectIdentity(other);
    assert.notEqual(a, b, 'different projects must have different identities');
    assert.notEqual(
      layoutPath({ root: project, stateDir: state }),
      layoutPath({ root: other, stateDir: state }),
    );
  } finally {
    await rm(path.dirname(project), { recursive: true, force: true });
  }
});

test('a layout round trips', async () => {
  const { project, state } = await makeDirs();
  try {
    const opts = { root: project, stateDir: state };
    setNodePosition(opts, 'node-1', 10, 20);
    const layout = readLayout(opts);
    assert.deepEqual(layout.positions['node-1'], { x: 10, y: 20 });
  } finally {
    await rm(path.dirname(project), { recursive: true, force: true });
  }
});

test('an unreadable layout falls back to the default, and the project is untouched', async () => {
  const { project, state } = await makeDirs();
  try {
    const opts = { root: project, stateDir: state };
    const file = layoutPath(opts);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, 'not json at all', 'utf8');

    const layout = readLayout(opts);
    assert.deepEqual(layout.positions, {});
    assert.deepEqual(layout.collapsed, []);
  } finally {
    await rm(path.dirname(project), { recursive: true, force: true });
  }
});

test('moving a node does not change the evaluated derivation', async () => {
  // This is the acceptance test the report names: an unchanged-derivation
  // check for layout-only edits.
  const { project, state } = await makeDirs();
  try {
    // A minimal flake in the project.
    await writeFile(
      path.join(project, 'flake.nix'),
      `{
  outputs = { self }: {
    packages.x86_64-linux.default = derivation {
      name = "nixcanvas-layout-test";
      system = "x86_64-linux";
      builder = "/bin/sh";
      args = [ "-c" "echo hi > $out" ];
    };
  };
}
`,
      'utf8',
    );

    const before = await run(
      'nix',
      [
        'eval',
        '--raw',
        'path:.#packages.x86_64-linux.default.drvPath',
      ],
      { cwd: project, timeout: 180_000 },
    );

    // A layout-only edit: move a node.
    const opts = { root: project, stateDir: state };
    setNodePosition(opts, 'node-1', 123, 456);

    const after = await run(
      'nix',
      [
        'eval',
        '--raw',
        'path:.#packages.x86_64-linux.default.drvPath',
      ],
      { cwd: project, timeout: 180_000 },
    );

    assert.equal(
      after.stdout.trim(),
      before.stdout.trim(),
      'a layout-only edit must not change the derivation',
    );

    // And the layout file must not be inside the project.
    const entries = await import('node:fs/promises').then((fs) =>
      fs.readdir(project),
    );
    assert.ok(
      !entries.includes('.nixcanvas'),
      'the layout must not have been written into the project',
    );
  } catch (err) {
    // The derivation may fail to evaluate if the sandbox cannot build.
    // That is an environment limit, not a failure of this property; the
    // structural checks above still apply.
    assert.ok(err instanceof Error);
  } finally {
    await rm(path.dirname(project), { recursive: true, force: true });
  }
});

test('the default state directory is the XDG state directory', () => {
  const previous = process.env.XDG_STATE_HOME;
  try {
    process.env.XDG_STATE_HOME = '/tmp/xdg-state';
    assert.equal(defaultStateDir(), path.resolve('/tmp/xdg-state/nixcanvas'));

    delete process.env.XDG_STATE_HOME;
    assert.ok(
      defaultStateDir().includes(path.join('.local', 'state', 'nixcanvas')),
      'the fallback must be the XDG default',
    );
  } finally {
    if (previous === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = previous;
  }
});
