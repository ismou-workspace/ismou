#!/usr/bin/env node
/**
 * Fixture tests for the release tools (phase 3 of the implementation plan).
 * Run: node tools/release/test.mjs
 */

import { strict as assert } from 'node:assert';
import { bump, compare, parse, satisfiesCaret } from './semver.mjs';

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`ok: ${name}`);
  } catch (e) {
    console.error(`FAIL: ${name}\n  ${e.message}`);
    process.exit(1);
  }
}

// --- SemVer: 0.x, caret behavior, prereleases, build metadata ------------------

test('caret ^0.2.3 accepts 0.2.x, rejects 0.3.0', () => {
  assert.ok(satisfiesCaret('0.2.5', '0.2.3'));
  assert.ok(!satisfiesCaret('0.3.0', '0.2.3'));
});

test('caret ^0.0.3 accepts only 0.0.3', () => {
  assert.ok(satisfiesCaret('0.0.3', '0.0.3'));
  assert.ok(!satisfiesCaret('0.0.4', '0.0.3'));
});

test('caret ^1.2.3 accepts 1.x, rejects 2.0.0', () => {
  assert.ok(satisfiesCaret('1.9.0', '1.2.3'));
  assert.ok(!satisfiesCaret('2.0.0', '1.2.3'));
  assert.ok(!satisfiesCaret('1.2.2', '1.2.3'));
});

test('prerelease orders below the release', () => {
  assert.ok(compare('1.0.0-rc.1', '1.0.0') < 0);
  assert.ok(compare('1.0.0-rc.2', '1.0.0-rc.1') > 0);
  assert.ok(compare('1.0.0-alpha', '1.0.0-alpha.1') < 0);
  assert.ok(compare('1.0.0-1', '1.0.0-alpha') < 0);
});

test('build metadata is ignored in comparison', () => {
  assert.equal(compare('1.0.0+abc', '1.0.0+def'), 0);
  assert.ok(compare('1.0.0+abc', '1.0.1') < 0);
});

test('bump handles 0.x and drops prerelease/build', () => {
  assert.equal(bump('0.9.9', 'minor'), '0.10.0');
  assert.equal(bump('1.2.3-rc.1+build', 'patch'), '1.2.4');
  assert.equal(bump('2.0.0', 'major'), '3.0.0');
});

test('parse rejects invalid versions', () => {
  assert.throws(() => parse('1.2'), /Invalid semver/);
  assert.throws(() => parse('1.2.3.4'), /Invalid semver/);
  assert.throws(() => parse('01.2.3'), /Invalid semver/);
});

console.log(`\n${passed} tests passed`);
