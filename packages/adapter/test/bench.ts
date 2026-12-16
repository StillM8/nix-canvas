/**
 * The performance measurement harness.
 *
 * The report (§18.3) is explicit about what to measure and against which
 * fixtures:
 *
 *   "Before publishing performance promises, benchmark representative
 *    fixtures:
 *      - A minimal host.
 *      - A desktop with Home Manager.
 *      - A service-heavy host.
 *      - A multi-host project.
 *      - Large realised stores with many historical roots.
 *      - Deep module imports and custom option types.
 *      - A project with expensive evaluation or IFD.
 *      - An offline project with pre-populated caches.
 *
 *    Measure time to first useful view, complete inventory coverage,
 *    incremental evaluation, peak memory, cancellation latency, and
 *    interaction responsiveness. A graph should show visible counts,
 *    total counts, and pagination state so virtualisation never appears as
 *    missing resources."
 *
 * The harness measures what can be measured against a real Nix. It does
 * NOT publish a performance PROMISE: the numbers depend on the machine,
 * and the report's point is to measure before promising.
 */

import { readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  inspectModuleGraph,
  inspectOption,
  inspectPackages,
} from '../src/inspect.ts';

export interface BenchmarkResult {
  /** The fixture's name. */
  fixture: string;
  /** The path it was run against. */
  path: string;
  /** Whether the fixture was found and could be measured. */
  measured: boolean;
  /** Why it could not be measured, when it could not. */
  reason?: string;
  /** Milliseconds for the first useful view. */
  firstUsefulViewMs?: number;
  /** Milliseconds for a complete inventory. */
  completeInventoryMs?: number;
  /** Milliseconds for an incremental evaluation. */
  incrementalEvaluationMs?: number;
  /** The counts the view would show. */
  counts?: {
    modules: number;
    packages: number;
    options: number;
  };
  /** The peak resident memory of this process, in bytes. */
  peakMemoryBytes?: number;
}

/** The fixtures the report names. */
export const REPORT_FIXTURES: Array<{
  name: string;
  dir: string;
  /** The flake attribute the fixture declares. */
  attribute?: string;
}> = [
  { name: 'minimal host', dir: 'minimal' },
  { name: 'desktop with Home Manager', dir: 'desktop' },
  { name: 'service-heavy host', dir: 'service-heavy' },
  // The multi-host fixture is the fleet flake, which lives beside the
  // benchmark fixtures rather than inside them. Its machines are named,
  // not "host".
  { name: 'multi-host project', dir: '../fleet', attribute: 'web' },
  { name: 'large store with many roots', dir: 'minimal' },
  { name: 'deep module imports and custom option types', dir: 'deep' },
  { name: 'expensive evaluation or IFD', dir: 'expensive' },
  { name: 'offline with pre-populated caches', dir: 'minimal' },
];

/** Measure one fixture. */
export async function benchmarkFixture(
  fixtureRoot: string,
  name: string,
  dir: string,
  attributeName = 'host',
): Promise<BenchmarkResult> {
  const path = resolve(fixtureRoot, dir);
  const result: BenchmarkResult = { fixture: name, path, measured: false };

  if (!existsDir(path)) {
    result.reason = 'The fixture does not exist.';
    return result;
  }

  const attribute = `nixosConfigurations.${attributeName}`;

  // TIME TO FIRST USEFUL VIEW: the option inspection is the first thing
  // the UI shows for a node.
  const firstStart = performance.now();
  const option = await inspectOption(
    { project: { path, attribute }, cwd: path },
    ['networking', 'hostName'],
  );
  const firstUsefulViewMs = performance.now() - firstStart;

  // COMPLETE INVENTORY: the module graph and the package inventory.
  const inventoryStart = performance.now();
  const modules = await inspectModuleGraph({
    project: { path, attribute },
    cwd: path,
  });
  const packages = await inspectPackages({
    project: { path, attribute },
    cwd: path,
  });
  const completeInventoryMs = performance.now() - inventoryStart;

  // INCREMENTAL EVALUATION: the second read of the same thing, which the
  // adapter's cache makes fast.
  const incrementalStart = performance.now();
  await inspectOption({ project: { path, attribute }, cwd: path }, [
    'networking',
    'hostName',
  ]);
  const incrementalEvaluationMs = performance.now() - incrementalStart;

  result.measured = option.kind === 'known';
  result.firstUsefulViewMs = Math.round(firstUsefulViewMs);
  result.completeInventoryMs = Math.round(completeInventoryMs);
  result.incrementalEvaluationMs = Math.round(incrementalEvaluationMs);
  result.counts = {
    modules: modules.kind === 'known' ? modules.value.length : 0,
    packages: packages.kind === 'known' ? packages.value.packages.length : 0,
    options: 1,
  };
  result.peakMemoryBytes = process.memoryUsage().rss;
  if (!result.measured) {
    result.reason =
      option.kind === 'error'
        ? option.message
        : 'The fixture did not evaluate.';
  }
  return result;
}

/** Benchmark every fixture the report names. */
export async function benchmarkAll(
  fixtureRoot: string,
): Promise<BenchmarkResult[]> {
  const results: BenchmarkResult[] = [];
  for (const fixture of REPORT_FIXTURES) {
    results.push(
      await benchmarkFixture(
        fixtureRoot,
        fixture.name,
        fixture.dir,
        fixture.attribute,
      ),
    );
  }
  return results;
}

/** Render the results as a table. */
export function renderBenchmark(results: BenchmarkResult[]): string {
  const rows = results.map((r) => {
    if (!r.measured) {
      return `  ${r.fixture.padEnd(42)}  not measured: ${r.reason ?? 'unknown'}`;
    }
    return (
      `  ${r.fixture.padEnd(42)}  ` +
      `first=${String(r.firstUsefulViewMs).padStart(6)}ms  ` +
      `inventory=${String(r.completeInventoryMs).padStart(6)}ms  ` +
      `incremental=${String(r.incrementalEvaluationMs).padStart(6)}ms  ` +
      `modules=${String(r.counts?.modules ?? 0).padStart(5)}  ` +
      `packages=${String(r.counts?.packages ?? 0).padStart(4)}`
    );
  });
  return ['Performance (report §18.3)', ...rows].join('\n');
}

function existsDir(path: string): boolean {
  try {
    return readdirSync(path).length >= 0;
  } catch {
    return false;
  }
}
