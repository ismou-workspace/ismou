#!/usr/bin/env node
/**
 * Boundaries Checker
 * Validates that cross-app dependencies only go through public contract packages,
 * never through another app's implementation or private packages.
 *
 * Intra-app dependencies (e.g., pass/web → pass/ui) are allowed.
 * Cross-app dependencies must use public contract packages only.
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '../..');

// Load registry to know which packages are public contracts
const registry = JSON.parse(readFileSync(join(ROOT, 'tools/release/artifacts.json'), 'utf-8'));

// Build set of public contract package names
const publicContracts = new Set();
for (const artifact of registry.artifacts) {
  if (artifact.kind === 'npm' && artifact.name?.includes('contracts')) {
    publicContracts.add(artifact.name);
  }
}

// Also include core contracts and artemis-contracts and base contracts
publicContracts.add('@ismou-workspace/core-contracts');
publicContracts.add('@ismou-workspace/artemis-contracts');
publicContracts.add('@ismou-workspace/contracts');

// SDK packages are always allowed
const sdkPackages = new Set([
  '@ismou-workspace/app-client',
  '@ismou-workspace/app-react',
  '@ismou-workspace/app-server',
  '@ismou-workspace/contracts',
  '@ismou-workspace/server-kit',
  '@ismou-workspace/test-kit',
  '@ismou-workspace/translations',
  '@ismou-workspace/tsconfig',
  '@ismou-workspace/ui',
  '@ismou-workspace/web-kit',
  '@ismou-workspace/mascot',
]);

// Build map of all internal package names to their owning app
// Format: package name → app id (or 'core', 'sdk', etc.)
const packageOwner = new Map();

function scanForPackages(dir, defaultOwner = null) {
  if (!existsSync(dir)) return;

  const pkgPath = join(dir, 'package.json');
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8'));
      if (pkg.name && pkg.name.startsWith('@ismou-workspace/')) {
        packageOwner.set(pkg.name, defaultOwner);
      }
    } catch {}
  }

  const entries = readdirSync(dir);
  for (const entry of entries) {
    const fullPath = join(dir, entry);
    const stat = statSync(fullPath);

    if (
      stat.isDirectory() &&
      !entry.startsWith('.') &&
      entry !== 'node_modules' &&
      entry !== 'dist'
    ) {
      // Determine owner based on path
      let owner = defaultOwner;
      if (fullPath.includes('/apps/')) {
        const match = fullPath.match(/\/apps\/([^/]+)/);
        if (match) owner = match[1];
      } else if (fullPath.includes('/core/')) {
        owner = 'core';
      } else if (fullPath.includes('/packages/')) {
        owner = 'sdk';
      }
      scanForPackages(fullPath, owner);
    }
  }
}

// Scan to build package ownership map
scanForPackages(join(ROOT, 'apps'));
scanForPackages(join(ROOT, 'core'));
scanForPackages(join(ROOT, 'packages'));

// Scan all package.json files for dependencies
const errors = [];

function getAppIdFromPath(pkgPath) {
  const rel = relative(ROOT, pkgPath);
  const appMatch = rel.match(/^apps\/([^/]+)/);
  if (appMatch) return appMatch[1];
  if (rel.startsWith('core/')) return 'core';
  if (rel.startsWith('packages/')) return 'sdk';
  return null;
}

function scanPackageJson(dir) {
  const pkgPath = join(dir, 'package.json');
  if (!existsSync(pkgPath)) return;

  const currentAppId = getAppIdFromPath(pkgPath);

  try {
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8'));
    const deps = { ...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies };

    for (const [depName, depVersion] of Object.entries(deps || {})) {
      // Check if this is an internal @ismou-workspace dependency
      if (depName.startsWith('@ismou-workspace/')) {
        // SDK packages are always allowed
        if (sdkPackages.has(depName)) continue;

        // Public contracts are always allowed
        if (publicContracts.has(depName)) continue;

        // Get the owner of this dependency
        const depOwner = packageOwner.get(depName);

        // If we know the owner and it's a different app, it's a cross-app private dependency
        if (depOwner && depOwner !== 'sdk' && depOwner !== 'core' && depOwner !== currentAppId) {
          const relPath = relative(ROOT, pkgPath);
          errors.push(
            `${relPath}: cross-app dependency on private package ${depName} (owned by '${depOwner}'). ` +
              `Cross-app dependencies must use public contract packages.`,
          );
        }

        // If we don't know the owner and it's not in our allowed lists, it's unregistered
        if (!depOwner) {
          const relPath = relative(ROOT, pkgPath);
          errors.push(
            `${relPath}: depends on unregistered package ${depName}. ` +
              `Only registered public contracts, SDK packages, and same-app private packages are allowed.`,
          );
        }
      }
    }
  } catch (e) {
    // Skip invalid JSON
  }
}

// Recursively scan directories
function scanDir(dir) {
  if (!existsSync(dir)) return;

  const entries = readdirSync(dir);
  for (const entry of entries) {
    const fullPath = join(dir, entry);
    const stat = statSync(fullPath);

    if (
      stat.isDirectory() &&
      !entry.startsWith('.') &&
      entry !== 'node_modules' &&
      entry !== 'dist'
    ) {
      scanDir(fullPath);
    } else if (entry === 'package.json') {
      scanPackageJson(dir);
    }
  }
}

// Scan apps, packages, and core directories
scanDir(join(ROOT, 'apps'));
scanDir(join(ROOT, 'packages'));
scanDir(join(ROOT, 'core'));

// Output
if (errors.length > 0) {
  console.error('Boundary violations found:');
  errors.forEach((e) => {
    console.error(`  - ${e}`);
  });
  process.exit(1);
} else {
  console.log('✓ All boundaries respected');
}
