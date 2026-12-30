#!/usr/bin/env node
/**
 * Packaging Checker
 * Validates that all artifacts are properly registered and have valid paths.
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '../..');

const registry = JSON.parse(readFileSync(join(ROOT, 'tools/release/artifacts.json'), 'utf-8'));

const errors = [];
const warnings = [];

// Check for duplicate IDs and names
const seenIds = new Set();
const seenNames = new Set();

for (const artifact of registry.artifacts) {
  // Duplicate ID check
  if (seenIds.has(artifact.id)) {
    errors.push(`Duplicate artifact ID: ${artifact.id}`);
  }
  seenIds.add(artifact.id);

  // Duplicate npm name check
  if (artifact.name) {
    if (seenNames.has(artifact.name)) {
      errors.push(`Duplicate npm package name: ${artifact.name}`);
    }
    seenNames.add(artifact.name);
  }

  // Check source version file exists
  if (artifact.sourceVersion) {
    const [filePath] = artifact.sourceVersion.split('#/');
    if (!existsSync(join(ROOT, filePath))) {
      errors.push(`Artifact ${artifact.id}: source file not found: ${filePath}`);
    }
  }

  // Check pack folder exists (for apps and core)
  if (artifact.packFolder) {
    if (!existsSync(join(ROOT, artifact.packFolder))) {
      errors.push(`Artifact ${artifact.id}: pack folder not found: ${artifact.packFolder}`);
    }
  }

  // Check published pointer directory exists
  if (artifact.publishedPointer) {
    const pointerDir = join(ROOT, artifact.publishedPointer).replace(/\/[^/]+$/, '');
    if (!existsSync(pointerDir)) {
      errors.push(`Artifact ${artifact.id}: pointer directory not found: ${pointerDir}`);
    }
  }

  // Check icon target exists (for apps)
  if (artifact.icon?.target) {
    if (!existsSync(join(ROOT, artifact.icon.target))) {
      warnings.push(`Artifact ${artifact.id}: icon target not found: ${artifact.icon.target}`);
    }
  }
}

// Check that all apps have corresponding artifacts
const appsDir = join(ROOT, 'apps');
if (existsSync(appsDir)) {
  const apps = readdirSync(appsDir);
  for (const app of apps) {
    const appPath = join(appsDir, app);
    if (statSync(appPath).isDirectory()) {
      const hasArtifact = registry.artifacts.some((a) => a.id === app && a.kind === 'app');
      if (!hasArtifact) {
        errors.push(`App directory '${app}' exists but has no artifact registration`);
      }
    }
  }
}

// Output
if (errors.length > 0) {
  console.error('Packaging errors:');
  errors.forEach((e) => {
    console.error(`  - ${e}`);
  });
  if (warnings.length > 0) {
    console.error('\nWarnings:');
    warnings.forEach((w) => {
      console.error(`  - ${w}`);
    });
  }
  process.exit(1);
} else {
  console.log('✓ Packaging checks passed');
  if (warnings.length > 0) {
    console.log('\nWarnings:');
    warnings.forEach((w) => {
      console.log(`  - ${w}`);
    });
  }
}
