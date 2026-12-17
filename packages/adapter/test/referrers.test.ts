/**
 * The referrer chains.
 *
 * nix-tree's `w` modal: the chains that lead to a path in the closure.
 * It answers the question a package list cannot — "why is this package
 * in my closure?".
 *
 * The graph comes from `nix-store --query --graph`, whose edges point
 * from a referencer to the thing it references.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  findChains,
  fullPath,
  nameOf,
  parseReferenceGraph,
} from '../src/referrers.ts';

const DOT = `
"kl3k6kkjdwmv20s74a9w7qsg3y5w9acy-gnused-4.10.drv" -> "0ng7bg8aip2gn8s3a5krc1ma3lbh1zfq-nixos-system.drv" [color = "green"];
"l622p70vy8k5sh7y5wizi5f2mic6ynpg-source-stdenv.sh" -> "0ng7bg8aip2gn8s3a5krc1ma3lbh1zfq-nixos-system.drv" [color = "blue"];
"abc123-leaf" -> "l622p70vy8k5sh7y5wizi5f2mic6ynpg-source-stdenv.sh" [color = "red"];
`;

test('the DOT output is parsed into edges', () => {
  const edges = parseReferenceGraph(DOT);
  assert.equal(edges.length, 3);
  assert.equal(
    edges[0]?.from,
    '/nix/store/kl3k6kkjdwmv20s74a9w7qsg3y5w9acy-gnused-4.10.drv',
  );
  assert.equal(
    edges[0]?.to,
    '/nix/store/0ng7bg8aip2gn8s3a5krc1ma3lbh1zfq-nixos-system.drv',
  );
});

test('the store directory is restored', () => {
  // The DOT output has BASE NAMES, because the store directory is the
  // same for all of them.
  assert.equal(fullPath('abc-name'), '/nix/store/abc-name');
  // A path that is already full is left alone.
  assert.equal(fullPath('/nix/store/abc-name'), '/nix/store/abc-name');
});

test('the name of a path drops the hash', () => {
  assert.equal(
    nameOf('/nix/store/1jfsw8w1f2xf7vfzn7m2xzwx0k4rly7b-jq-1.8.2.drv'),
    'jq-1.8.2.drv',
  );
});

test('a chain runs from the root to the dependency', () => {
  const edges = parseReferenceGraph(DOT);
  const chains = findChains(edges, '/nix/store/abc123-leaf');

  assert.ok(chains.length > 0, 'a chain must be found');
  const longest = chains[chains.length - 1];
  // ROOT FIRST: the system at the top, the dependency at the bottom.
  // That is the direction the question is asked in — "why is this in MY
  // system" — and the direction nix-tree shows.
  assert.deepEqual(longest?.steps, [
    '/nix/store/0ng7bg8aip2gn8s3a5krc1ma3lbh1zfq-nixos-system.drv',
    '/nix/store/l622p70vy8k5sh7y5wizi5f2mic6ynpg-source-stdenv.sh',
    '/nix/store/abc123-leaf',
  ]);
});

test('the shortest chain comes first', () => {
  // The shortest chain is the most useful, so it comes first.
  const edges = parseReferenceGraph(DOT);
  const chains = findChains(
    edges,
    '/nix/store/0ng7bg8aip2gn8s3a5krc1ma3lbh1zfq-nixos-system.drv',
  );
  const lengths = chains.map((c) => c.length);
  const sorted = [...lengths].sort((a, b) => a - b);
  assert.deepEqual(lengths, sorted);
});

test('a path nothing references has no chain', () => {
  const edges = parseReferenceGraph(DOT);
  const chains = findChains(edges, '/nix/store/nothing-references-this');
  assert.equal(chains.length, 0);
});

test('the search is bounded', () => {
  // The reference graph of a real system is large, and a cycle would
  // otherwise never end.
  const edges = parseReferenceGraph(DOT);
  const chains = findChains(edges, '/nix/store/abc123-leaf', {
    maxChains: 1,
  });
  assert.ok(chains.length <= 1);
});

test('a cycle does not hang the search', () => {
  const cyclic = `
"a" -> "b";
"b" -> "c";
"c" -> "a";
`;
  const edges = parseReferenceGraph(cyclic);
  const chains = findChains(edges, '/nix/store/a', { maxDepth: 10 });
  assert.ok(Array.isArray(chains));
});
