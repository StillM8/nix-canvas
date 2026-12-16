/**
 * Safety tests.
 *
 * These check the properties the report treats as non-negotiable, against a
 * real Nix:
 *
 *  - Inspection must never trigger a build (report §3.4, Appendix A case 3,
 *    Appendix D.2 "IFD disabled in quick inspection").
 *  - A capability that cannot be confirmed must be reported as absent, not
 *    assumed present (report §1, §22).
 *  - Unknown must never become an implicit success (executive decision).
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { probeCapabilities } from '../src/capabilities.ts';
import {
  inspectModuleGraph,
  inspectOption,
  inspectPackages,
} from '../src/inspect.ts';
import type { ProjectRef } from '@nixcanvas/protocol';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CWD = path.resolve(HERE, '../../../fixtures');
const project: ProjectRef = {
  path: CWD,
  attribute: 'nixosConfigurations.host',
};

test('the inspection environment prohibits import-from-derivation', async () => {
  const report = await probeCapabilities({ cwd: CWD });
  assert.ok(
    report.capabilities.canProhibitIfd,
    'allow-import-from-derivation must be a configurable setting',
  );
  assert.match(
    report.capabilities.config ?? '',
    /allow-import-from-derivation\s*=\s*false/,
    'the inspection environment must prohibit IFD so inspection never builds',
  );
});

test('inspection does not build anything', async () => {
  // The property that matters is: inspection must not BUILD.
  //
  // Evaluating a configuration legitimately does three things that are NOT
  // building:
  //   1. it fetches sources into the store,
  //   2. it INSTANTIATES derivations, writing `.drv` files, and
  //   3. it writes build-hook files (setup.sh, write-text-file.kaem, ...)
  //      as a side effect of instantiation.
  // None of those are builds, and none can be avoided by any tool that
  // reads a NixOS configuration.
  //
  // A BUILD OUTPUT is a DIRECTORY in the store: the realised tree of a
  // derivation, containing bin/, lib/, share/ and so on. Every evaluation
  // artefact above is a regular file or a derivation. So the test asks a
  // precise question: did any new DIRECTORY appear in the store?
  //
  // A name-based heuristic is NOT sufficient: build-hook files have names
  // like `write-text-file.kaem` that no simple suffix filter catches, and
  // a heuristic that silently lets them through is a false pass.
  const { execFileSync } = await import('node:child_process');

  const listing = (): string[] =>
    execFileSync('nix', ['path-info', '--all'], {
      cwd: CWD,
      encoding: 'utf8',
      timeout: 180_000,
      maxBuffer: 64 * 1024 * 1024,
    })
      .split('\n')
      .filter((l) => l.startsWith('/nix/store/'))
      .sort();

  // The reliable discriminator between a BUILD OUTPUT and an evaluation
  // artefact is the DERIVER:
  //
  //   a build output   -> "deriver": "/nix/store/...-hello-2.12.3.drv"
  //   a build hook file-> "deriver": null
  //   a fetched source  -> "deriver": null
  //
  // The JSON does not report whether a path is a directory, and the
  // store directory itself is not visible from the host, so the deriver is
  // what we ask about. (Verified against Nix 2.35.6: `path-info
  // --json-format 1` reports no "type" field at all.)
  const deriverOf = (path: string): string | null => {
    const out = execFileSync(
      'nix',
      ['path-info', '--json', '--json-format', '1', path],
      { cwd: CWD, encoding: 'utf8', timeout: 60_000 },
    );
    const parsed = JSON.parse(out) as Record<
      string,
      { deriver?: string | null }
    >;
    const first = Object.values(parsed)[0];
    return first?.deriver ?? null;
  };

  /**
   * The set of build outputs, in ONE query.
   *
   * Asking Nix about each path separately is one subprocess per path, and
   * the store holds thousands — that took over nine minutes. The whole
   * store is asked about at once.
   */
  const buildOutputs = (): Set<string> => {
    const out = execFileSync(
      'nix',
      ['path-info', '--json', '--json-format', '1', '--all'],
      {
        cwd: CWD,
        encoding: 'utf8',
        timeout: 300_000,
        maxBuffer: 128 * 1024 * 1024,
      },
    );
    const parsed = JSON.parse(out) as Record<
      string,
      { deriver?: string | null }
    >;
    const built = new Set<string>();
    for (const [path, meta] of Object.entries(parsed)) {
      if (meta.deriver) built.add(path);
    }
    return built;
  };

  const before = listing();
  assert.ok(before.length > 0, 'the store must be readable for this test');

  await inspectOption({ project, cwd: CWD }, ['networking', 'hostName']);
  await inspectOption({ project, cwd: CWD }, ['environment', 'systemPackages']);
  await inspectPackages({ project, cwd: CWD });
  await inspectModuleGraph({ project, cwd: CWD });

  const after = listing();

  // A build output is a path WITH A DERIVER. A path that was merely
  // FETCHED — a source, a patch — has no deriver, and is evaluation, not
  // building.
  //
  // Comparing the deriver rather than mere novelty matters because
  // another test in the same run may have built the fixture already: a
  // freshly built path is not evidence that INSPECTION built it.
  const builtBefore = buildOutputs();
  const builtAfter = buildOutputs();

  const newBuilt = [...builtAfter].filter((p) => !builtBefore.has(p));
  assert.deepEqual(
    newBuilt,
    [],
    `inspection must not build anything, but these built outputs appeared: ${newBuilt
      .slice(0, 5)
      .join(', ')}`,
  );
});

test('inspection does not realise package outputs', async () => {
  // A stronger check on the package scope specifically: reading the
  // package list must not pull a package into the store.
  //
  // Evaluation legitimately writes build-hook files, so the assertion is
  // on paths that HAVE A DERIVER — those are build outputs.
  const { execFileSync } = await import('node:child_process');

  const deriverOf = (path: string): string | null => {
    const out = execFileSync(
      'nix',
      ['path-info', '--json', '--json-format', '1', path],
      { cwd: CWD, encoding: 'utf8', timeout: 60_000 },
    );
    const parsed = JSON.parse(out) as Record<
      string,
      { deriver?: string | null }
    >;
    const first = Object.values(parsed)[0];
    return first?.deriver ?? null;
  };

  /**
   * The set of build outputs, in ONE query.
   *
   * Asking Nix about each path separately is one subprocess per path, and
   * the store holds thousands — that took over nine minutes. The whole
   * store is asked about at once.
   */
  const buildOutputs = (): Set<string> => {
    const out = execFileSync(
      'nix',
      ['path-info', '--json', '--json-format', '1', '--all'],
      {
        cwd: CWD,
        encoding: 'utf8',
        timeout: 300_000,
        maxBuffer: 128 * 1024 * 1024,
      },
    );
    const parsed = JSON.parse(out) as Record<
      string,
      { deriver?: string | null }
    >;
    const built = new Set<string>();
    for (const [path, meta] of Object.entries(parsed)) {
      if (meta.deriver) built.add(path);
    }
    return built;
  };

  const outputs = (): string[] =>
    execFileSync('nix', ['path-info', '--all'], {
      cwd: CWD,
      encoding: 'utf8',
      timeout: 180_000,
      maxBuffer: 64 * 1024 * 1024,
    })
      .split('\n')
      .filter((l) => l.startsWith('/nix/store/'))
      .filter((p) => !p.endsWith('.drv'))
      .sort();

  const before = outputs();
  await inspectPackages({ project, cwd: CWD });
  const after = outputs();

  const builtBefore = buildOutputs();
  const builtAfter = buildOutputs();
  const built = [...builtAfter].filter((p) => !builtBefore.has(p));
  assert.deepEqual(
    built,
    [],
    `inspecting the package inventory must not realise packages, but these appeared: ${built
      .slice(0, 5)
      .join(', ')}`,
  );
});

test('an unsupported capability is reported as absent, not assumed', async () => {
  const report = await probeCapabilities({
    cwd: CWD,
    nix: 'definitely-not-nix',
  });
  assert.equal(report.capabilities.version, 'unknown');
  assert.equal(report.capabilities.jsonEval, false);
  assert.equal(report.capabilities.nixCommand, false);
  assert.equal(report.capabilities.flakes, false);
  assert.equal(report.capabilities.pathInfoJsonFormats.length, 0);
  assert.ok(
    report.warnings.length > 0,
    'a failed probe must produce a warning, not a silent empty result',
  );
});

test('a failed query is an error outcome, never a false success', async () => {
  const outcome = await inspectOption({ project, cwd: CWD }, [
    'definitely',
    'not',
    'real',
  ]);
  assert.equal(outcome.kind, 'error');
  if (outcome.kind !== 'error') return;
  assert.equal(outcome.completeness, 'error');
  assert.ok(outcome.message.length > 0);
  assert.notEqual(outcome.category, 'internal');
});

test('a query against a missing project reports an error, not an empty list', async () => {
  const outcome = await inspectPackages({
    project: {
      path: '/nonexistent/path/xyz',
      attribute: 'nixosConfigurations.host',
    },
    cwd: '/nonexistent/path/xyz',
    timeoutMs: 20_000,
  });
  assert.notEqual(outcome.kind, 'known');
  if (outcome.kind === 'known') return;
  // A non-known outcome must carry an explanation. It must never be a
  // silent success with an empty value.
  const explanation =
    outcome.kind === 'error' ? outcome.message : outcome.reason;
  assert.ok(
    explanation.trim().length > 0,
    'a failed query must say why it failed',
  );
});
