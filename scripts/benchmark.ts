/**
 * Run the performance benchmark.
 *
 * The report (§18.3) names the fixtures and says: "Before publishing
 * performance promises, benchmark representative fixtures." This script
 * measures them. It does not publish a PROMISE: the numbers depend on the
 * machine, the store and the network.
 *
 * Usage:
 *   PATH="$PWD/scripts/bin:$PATH" node scripts/benchmark.ts
 */

import {
  benchmarkAll,
  renderBenchmark,
} from '../packages/adapter/test/bench.ts';
import { resolve } from 'node:path';

const root = resolve(process.cwd(), 'fixtures/bench');
const results = await benchmarkAll(root);

console.log(renderBenchmark(results));
console.log();
console.log(
  'These numbers describe THIS machine and THIS store. They are not a ' +
    'promise.',
);

const measured = results.filter((r) => r.measured).length;
console.log(
  `\n${measured} of ${results.length} fixtures were measured. ` +
    'A fixture that could not be measured says so.',
);
