#!/usr/bin/env node

/**
 * Ismou Release Planner
 * Reads artifacts.json, the workspace graph, and the source version files to produce a
 * release plan. Read-only: it never writes anything.
 *
 * Usage:
 *   node tools/release/plan.mjs           # Human-readable plan
 *   node tools/release/plan.mjs --json    # Structured JSON plan
 *   node tools/release/plan.mjs --check   # Validate; exit 1 on any error
 *
 * Pending release selection compares each registered source's desired version with its
 * published pointer (and artifact-qualified git tags when available):
 * - same version, identical state: no release;
 * - newer source version with no completed pointer: pending;
 * - source older than the published pointer: error (never roll back);
 * - same version with a different bundle hash: integrity conflict, fails closed.
 */

import { execSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildGraph, dependentsClosure, findCycle, scanWorkspace } from './graph.mjs';
import { compare, parse } from './semver.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '../..');

const args = process.argv.slice(2);
const jsonOutput = args.includes('--json');
const checkMode = args.includes('--check');

const errors = [];
const warnings = [];

// --- Registry ---------------------------------------------------------------

const registryPath = join(ROOT, 'tools/release/artifacts.json');
if (!existsSync(registryPath)) {
  console.error('Error: tools/release/artifacts.json not found');
  process.exit(1);
}
const registry = JSON.parse(readFileSync(registryPath, 'utf-8'));

const seenIds = new Set();
const seenNames = new Set();
for (const artifact of registry.artifacts) {
  if (seenIds.has(artifact.id)) errors.push(`Duplicate artifact ID: ${artifact.id}`);
  seenIds.add(artifact.id);
  if (artifact.name) {
    if (seenNames.has(artifact.name)) errors.push(`Duplicate npm package name: ${artifact.name}`);
    seenNames.add(artifact.name);
  }
}

// --- Workspace graph ---------------------------------------------------------

const packages = scanWorkspace(ROOT);
const { graph, reverse, unresolved } = buildGraph(packages);

for (const { from, dep } of unresolved) {
  errors.push(
    `Unresolved internal dependency: ${from} depends on ${dep}, no workspace package matches`,
  );
}

const cycle = findCycle(graph);
if (cycle) errors.push(`Dependency cycle: ${cycle.join(' → ')}`);

// Every publishable package must be registered; every registered npm artifact must exist.
const registeredNames = new Set(registry.artifacts.map((a) => a.name).filter(Boolean));
for (const pkg of packages) {
  if (pkg.private) continue;
  if (pkg.name.startsWith('@ismou-workspace/') && !registeredNames.has(pkg.name)) {
    errors.push(`Unregistered publishable package: ${pkg.name} (${pkg.path})`);
  }
}

// --- Versions and pointers ---------------------------------------------------

function readJson(path) {
  return JSON.parse(readFileSync(join(ROOT, path), 'utf-8'));
}

function readSourceVersion(sourcePath) {
  const [filePath, pointer] = sourcePath.split('#/');
  const fullPath = join(ROOT, filePath);
  if (!existsSync(fullPath)) return { error: `source file not found: ${filePath}` };
  try {
    const content = JSON.parse(readFileSync(fullPath, 'utf-8'));
    const value = pointer ? content[pointer] : content.version;
    if (!value) return { error: `no version at ${sourcePath}` };
    parse(value); // validates semver
    return { value };
  } catch (e) {
    return { error: `${filePath}: ${e.message}` };
  }
}

/** The artifact-qualified tags that exist in the local repository, as a Set of "id@version". */
function existingTags() {
  try {
    const out = execSync('git tag --list', { cwd: ROOT, encoding: 'utf-8' });
    return new Set(out.trim().split('\n').filter(Boolean));
  } catch {
    return new Set();
  }
}
const tags = existingTags();

const plan = [];
for (const artifact of registry.artifacts) {
  const entry = {
    id: artifact.id,
    kind: artifact.kind,
    name: artifact.name ?? null,
    tag: artifact.tag ?? null,
    outputs: artifact.outputs ?? [],
    imageRepository: artifact.imageRepository ?? null,
  };

  if (artifact.sourceVersion) {
    const result = readSourceVersion(artifact.sourceVersion);
    if (result.error) {
      errors.push(`Artifact ${artifact.id}: ${result.error}`);
      entry.version = null;
    } else {
      entry.version = result.value;
    }
  }

  // Published pointer comparison (apps and core).
  if (artifact.publishedPointer && entry.version) {
    const pointerPath = join(ROOT, artifact.publishedPointer);
    if (!existsSync(pointerPath)) {
      warnings.push(
        `Artifact ${artifact.id}: no published pointer at ${artifact.publishedPointer}`,
      );
      entry.published = null;
      entry.pending = true;
    } else {
      const pointer = readJson(artifact.publishedPointer);
      entry.published = pointer.version;
      const order = compare(entry.version, pointer.version);
      if (order < 0) {
        errors.push(
          `Artifact ${artifact.id}: source ${entry.version} is older than published ${pointer.version} (never roll back)`,
        );
        entry.pending = false;
      } else if (order === 0) {
        entry.pending = false;
        entry.note = 'same version as published pointer; bundle hash verified at publish time';
      } else {
        entry.pending = true;
      }
    }
  } else if (entry.version) {
    // npm packages: pending when the artifact-qualified tag does not exist yet.
    const tag = (artifact.tag ?? '').replace('{version}', entry.version);
    entry.pending = !tags.has(tag);
  }

  // Verification closure: what a change to this artifact must verify.
  if (artifact.name && reverse.has(artifact.name)) {
    entry.verifies = [...dependentsClosure(reverse, artifact.name)].sort();
  } else {
    entry.verifies = [];
  }

  plan.push(entry);
}

// --- Output ------------------------------------------------------------------

const result = {
  valid: errors.length === 0,
  artifactCount: plan.length,
  pending: plan.filter((a) => a.pending).map((a) => a.id),
  artifacts: plan,
  errors,
  warnings,
};

if (jsonOutput) {
  console.log(JSON.stringify(result, null, 2));
} else {
  console.log('Ismou Release Plan');
  console.log('==================');
  console.log(`Artifacts: ${result.artifactCount}`);
  console.log(`Status: ${result.valid ? 'VALID' : 'INVALID'}`);
  console.log(`Pending releases: ${result.pending.length ? result.pending.join(', ') : 'none'}`);
  console.log('');
  if (errors.length) {
    console.log('Errors:');
    errors.forEach((e) => {
      console.log(`  - ${e}`);
    });
    console.log('');
  }
  if (warnings.length) {
    console.log('Warnings:');
    warnings.forEach((w) => {
      console.log(`  - ${w}`);
    });
    console.log('');
  }
  console.log('Artifacts:');
  for (const a of plan) {
    const pending = a.pending ? ' [PENDING]' : '';
    const published = a.published ? ` (published ${a.published})` : '';
    console.log(`  - ${a.id} (${a.kind}) v${a.version ?? '?'}${published}${pending}`);
  }
}

if (checkMode && errors.length > 0) process.exit(1);
