#!/usr/bin/env node

/**
 * Ismou Pointer Publisher
 * Updates generated published pointer files (ismou-app.json, ismou-release.json)
 * based on source manifests and built artifacts.
 *
 * Usage:
 *   node tools/release/pointer.mjs <artifact-id> [--dry-run]
 */

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '../..');

// Parse args
const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const artifactId = args.find((a) => !a.startsWith('--'));

if (!artifactId) {
  console.error('Usage: node tools/release/pointer.mjs <artifact-id> [--dry-run]');
  process.exit(1);
}

// Load registry
const registry = JSON.parse(readFileSync(join(ROOT, 'tools/release/artifacts.json'), 'utf-8'));

const artifact = registry.artifacts.find((a) => a.id === artifactId);
if (!artifact) {
  console.error(`Error: Unknown artifact ID: ${artifactId}`);
  process.exit(1);
}

if (!artifact.publishedPointer) {
  console.error(`Error: Artifact ${artifactId} has no publishedPointer`);
  process.exit(1);
}

// Read source version
function readSourceVersion(sourcePath) {
  const [filePath, jsonPointer] = sourcePath.split('#/');
  const fullPath = join(ROOT, filePath);
  const content = JSON.parse(readFileSync(fullPath, 'utf-8'));
  return jsonPointer ? content[jsonPointer] : content.version;
}

const sourceVersion = readSourceVersion(artifact.sourceVersion);

// Read existing pointer if it exists
const pointerPath = join(ROOT, artifact.publishedPointer);
let existingPointer = null;
if (existsSync(pointerPath)) {
  existingPointer = JSON.parse(readFileSync(pointerPath, 'utf-8'));
}

// Monotonicity checks
if (existingPointer) {
  const existingVersion = existingPointer.version;

  // Compare versions (simple semver comparison)
  const parse = (v) => v.split('.').map(Number);
  const [svMajor, svMinor, svPatch] = parse(sourceVersion);
  const [evMajor, evMinor, evPatch] = parse(existingVersion);

  const sourceIsNewer =
    svMajor > evMajor ||
    (svMajor === evMajor && svMinor > evMinor) ||
    (svMajor === evMajor && svMinor === evMinor && svPatch > evPatch);

  const sameVersion = sourceVersion === existingVersion;

  if (!sourceIsNewer && !sameVersion) {
    console.error(
      `Error: Source version ${sourceVersion} is older than published ${existingVersion}`,
    );
    console.error('Refusing to roll back published pointer.');
    process.exit(1);
  }

  if (sameVersion) {
    console.log(`Pointer already at version ${sourceVersion}. No update needed.`);
    process.exit(0);
  }
}

// Build the new pointer content
// For apps, we need to preserve the existing structure and update version
let newPointer;
if (artifact.kind === 'app') {
  // Read the source manifest for full content
  const [sourcePath] = artifact.sourceVersion.split('#/');
  const sourceContent = JSON.parse(readFileSync(join(ROOT, sourcePath), 'utf-8'));

  newPointer = {
    ...sourceContent,
    version: sourceVersion,
    // Note: bundle URL and sha256 should be set by the actual build process
    // This is a simplified version - in production, the packer would compute these
  };
} else if (artifact.kind === 'core') {
  // Core pointer structure
  newPointer = {
    version: sourceVersion,
    // Additional core release fields would go here
  };
} else {
  console.error(`Error: Pointer publishing not implemented for kind: ${artifact.kind}`);
  process.exit(1);
}

if (dryRun) {
  console.log('Dry run - would write:');
  console.log(JSON.stringify(newPointer, null, 2));
} else {
  writeFileSync(pointerPath, JSON.stringify(newPointer, null, 2) + '\n');
  console.log(`✓ Updated ${artifact.publishedPointer} to version ${sourceVersion}`);
}
