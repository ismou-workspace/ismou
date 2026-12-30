#!/usr/bin/env node
/**
 * Ismou Release Bump Tool
 * Bumps artifact source versions and propagates to dependents per the release rules:
 * - a changed runtime dependency always rebuilds and patch-bumps affected runtime
 *   artifacts (app, core, extension), even when its semver range still accepts it;
 * - a public npm dependent is released when its published dependency manifest changes
 *   (the dependency bump breaks its caret range);
 * - updating @ismou-workspace/contracts updates PLATFORM_VERSION atomically.
 *
 * Usage:
 *   node tools/release/bump.mjs <artifact-id> <patch|minor|major> [...more]
 *   node tools/release/bump.mjs notes patch mail-contracts minor
 *
 * Prints the complete direct and dependent release set. Review the diff before committing.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildGraph, scanWorkspace } from './graph.mjs';
import { bump as bumpVersion, satisfiesCaret } from './semver.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '../..');

const args = process.argv.slice(2);
if (args.length < 2 || args.length % 2 !== 0) {
  console.error('Usage: node tools/release/bump.mjs <artifact-id> <patch|minor|major> [...more]');
  console.error('Example: node tools/release/bump.mjs notes patch mail-contracts minor');
  process.exit(1);
}

const registry = JSON.parse(readFileSync(join(ROOT, 'tools/release/artifacts.json'), 'utf-8'));
const artifactById = new Map(registry.artifacts.map((a) => [a.id, a]));

// --- Workspace graph and artifact ↔ package mapping ---------------------------

const packages = scanWorkspace(ROOT);
const { reverse, unresolved } = buildGraph(packages);
if (unresolved.length) {
  for (const { from, dep } of unresolved) {
    console.error(`Unresolved internal dependency: ${from} → ${dep}`);
  }
  process.exit(1);
}

/** Maps a workspace package name to the artifact that releases it. */
const nodeToArtifact = new Map();
for (const artifact of registry.artifacts) {
  if (artifact.kind === 'npm' && artifact.name) {
    nodeToArtifact.set(artifact.name, artifact.id);
  } else if (artifact.kind === 'app') {
    nodeToArtifact.set(`@ismou-workspace/${artifact.id}-api`, artifact.id);
  } else if (artifact.kind === 'core') {
    nodeToArtifact.set('@ismou-workspace/core-api', artifact.id);
  } else if (artifact.kind === 'extension' && artifact.name) {
    nodeToArtifact.set(artifact.name, artifact.id);
  }
}

// --- Version read/write on source files ---------------------------------------

function sourceFileOf(artifact) {
  const [filePath, pointer] = artifact.sourceVersion.split('#/');
  return { filePath, pointer: pointer ?? 'version' };
}

function readVersion(artifact) {
  const { filePath, pointer } = sourceFileOf(artifact);
  const content = JSON.parse(readFileSync(join(ROOT, filePath), 'utf-8'));
  return content[pointer];
}

function writeVersion(artifact, version) {
  const { filePath, pointer } = sourceFileOf(artifact);
  const full = join(ROOT, filePath);
  const content = JSON.parse(readFileSync(full, 'utf-8'));
  content[pointer] = version;
  writeFileSync(full, JSON.stringify(content, null, 2) + '\n');
}

// --- Direct bumps --------------------------------------------------------------

const RUNTIME_KINDS = new Set(['app', 'core', 'extension']);
const changes = new Map(); // artifactId → { old, next, level, direct }

for (let i = 0; i < args.length; i += 2) {
  const id = args[i];
  const level = args[i + 1];
  const artifact = artifactById.get(id);
  if (!artifact) {
    console.error(`Unknown artifact ID: ${id}`);
    process.exit(1);
  }
  if (!artifact.sourceVersion) {
    console.error(`Artifact ${id} has no sourceVersion`);
    process.exit(1);
  }
  if (changes.has(id)) {
    console.error(`Artifact ${id} listed twice`);
    process.exit(1);
  }
  const old = readVersion(artifact);
  let next;
  try {
    next = bumpVersion(old, level);
  } catch (e) {
    console.error(`Artifact ${id}: ${e.message}`);
    process.exit(1);
  }
  changes.set(id, { old, next, level, direct: true });
}

// --- Propagation to dependents -------------------------------------------------

// Queue of (workspace package name, old version, new version) whose dependents must be
// considered. Direct bumps seed it with their releasing package node.
const queue = [];
for (const [id, change] of changes) {
  const node = [...nodeToArtifact.entries()].find(([, a]) => a === id)?.[0];
  if (node) queue.push({ node, old: change.old, next: change.next });
}

while (queue.length) {
  const { node, old, next } = queue.shift();
  for (const dependentPkg of reverse.get(node) ?? []) {
    const dependentId = nodeToArtifact.get(dependentPkg);
    if (!dependentId || changes.has(dependentId)) continue;
    const dependent = artifactById.get(dependentId);
    const isRuntime = RUNTIME_KINDS.has(dependent.kind);
    // npm dependents release only when the bump breaks their caret range; runtime
    // artifacts always rebuild (their bundles contain the dependency's code).
    if (!isRuntime && satisfiesCaret(next, old)) continue;
    const depOld = readVersion(dependent);
    const depNext = bumpVersion(depOld, 'patch');
    changes.set(dependentId, { old: depOld, next: depNext, level: 'patch', direct: false });
    queue.push({ node: dependentPkg, old: depOld, next: depNext });
  }
}

// --- Write ---------------------------------------------------------------------

for (const [id, change] of changes) {
  const artifact = artifactById.get(id);
  writeVersion(artifact, change.next);
  const origin = change.direct ? change.level : 'patch (dependent)';
  console.log(`${change.direct ? '✓' : '↳'} ${id}: ${change.old} → ${change.next} (${origin})`);
}

// PLATFORM_VERSION tracks @ismou-workspace/contracts atomically (a test checks equality).
const contractsChange = changes.get('contracts');
if (contractsChange) {
  const platformPath = join(ROOT, 'packages/contracts/src/platform.ts');
  if (existsSync(platformPath)) {
    const content = readFileSync(platformPath, 'utf-8');
    const updated = content.replace(
      /export const PLATFORM_VERSION = '[^']+';/,
      `export const PLATFORM_VERSION = '${contractsChange.next}';`,
    );
    if (updated !== content) {
      writeFileSync(platformPath, updated);
      console.log(
        `✓ PLATFORM_VERSION → ${contractsChange.next} (packages/contracts/src/platform.ts)`,
      );
    }
  }
}

console.log(`\n${changes.size} artifact(s) to release:`);
for (const [id, change] of changes) {
  console.log(`  - ${id}@${change.next}${change.direct ? '' : ' (dependent)'}`);
}
console.log('\nReview the complete diff, then run `pnpm release:plan` to verify.');
