#!/usr/bin/env node
/**
 * Ismou Release Publisher
 * Publishes the artifacts selected by the release plan, then updates the generated
 * published pointers monotonically. Every step is idempotent: existing npm versions,
 * tags, releases, assets and pointers are verified and skipped, never recreated.
 *
 * Usage:
 *   node tools/release/publish.mjs plan [--json]          # pending artifacts (read-only)
 *   node tools/release/publish.mjs npm [--dry-run]        # pending npm packages, topological order
 *   node tools/release/publish.mjs bundles [--dry-run]    # app/core bundles + GitHub releases + pointers
 *   node tools/release/publish.mjs extensions [--dry-run] # browser extension zips + GitHub releases
 *   node tools/release/publish.mjs images [--dry-run]     # container images, versioned then latest
 *   node tools/release/publish.mjs all [--dry-run]        # npm, then bundles, then extensions, then images
 *   node tools/release/publish.mjs --pointer <artifact-id> --bundle-sha256 <hex> [--bundle-url <url>]
 *
 * The pointer publisher (--pointer) updates only the generated pointer file owned by the
 * artifact, with monotonicity guarantees:
 * 1. abort if the hand-written desired version advanced while the build was running;
 * 2. abort if the published pointer is already newer;
 * 3. skip an identical pointer; reject the same version with a different hash;
 * 4. never roll back: an older source version than the pointer fails closed.
 *
 * npm publishing relies on trusted publishing (OIDC): the workflow holds id-token: write
 * and each package's trusted publisher binds it to this repository and workflow file.
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildGraph, scanWorkspace, topologicalOrder } from './graph.mjs';
import { compare } from './semver.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '../..');

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const jsonOutput = args.includes('--json');
const command = args.find((a) => !a.startsWith('--'));
const flagValue = (flag) => {
  const index = args.indexOf(flag);
  return index !== -1 ? args[index + 1] : undefined;
};

const registry = JSON.parse(readFileSync(join(ROOT, 'tools/release/artifacts.json'), 'utf-8'));
const artifactById = new Map(registry.artifacts.map((a) => [a.id, a]));

// --- Helpers ---------------------------------------------------------------

function run(command, commandArgs, options = {}) {
  const display = [command, ...commandArgs].join(' ');
  if (dryRun) {
    console.log(`  [dry-run] ${display}`);
    return { status: 0, stdout: '' };
  }
  console.log(`  $ ${display}`);
  const result = spawnSync(command, commandArgs, {
    cwd: ROOT,
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'pipe'],
    ...options,
  });
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.status !== 0 && !options.allowFailure) {
    throw new Error(`Command failed (${result.status}): ${display}`);
  }
  return result;
}

function tryRun(command, commandArgs) {
  const result = spawnSync(command, commandArgs, {
    cwd: ROOT,
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return { ok: result.status === 0, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

// Tags record immutable published outputs (an npm version, a GitHub release).
// Create the tag locally when absent — a re-run fetches it from the remote —
// and push it immediately: a later phase failing must not lose the record,
// and gh release create --verify-tag checks the tag on the remote.
function ensureTag(tag) {
  const exists = tryRun('git', ['rev-parse', '-q', '--verify', `refs/tags/${tag}`]);
  if (!exists.ok) run('git', ['tag', tag]);
  run('git', ['push', 'origin', `refs/tags/${tag}`]);
}

function readJson(path) {
  return JSON.parse(readFileSync(join(ROOT, path), 'utf-8'));
}

function readSourceVersion(artifact) {
  const [filePath, pointer] = artifact.sourceVersion.split('#/');
  const content = readJson(filePath);
  return pointer ? content[pointer] : content.version;
}

function sha256Of(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

/** The artifact-qualified tag of an artifact at a version (`notes@1.0.2`). */
function tagOf(artifact, version) {
  return (artifact.tag ?? `${artifact.id}@{version}`).replace('{version}', version);
}

/** Existing git tags, as a Set. */
function existingTags() {
  const result = tryRun('git', ['tag', '--list']);
  return new Set(result.stdout.trim().split('\n').filter(Boolean));
}

/** Whether an npm version exists in the registry. */
function npmVersionExists(name, version) {
  const result = tryRun('npm', ['view', `${name}@${version}`, 'version']);
  return result.ok && result.stdout.trim() === version;
}

/**
 * Wait for a just-published version to become visible. npm accepts the publish
 * before its registry finishes propagating (observed ~75s), so a single immediate
 * check reports a spurious failure on every release.
 */
function waitForNpmVersion(name, version, attempts = 12, delaySeconds = 15) {
  for (let attempt = 1; attempt <= attempts; attempt++) {
    if (npmVersionExists(name, version)) return true;
    if (attempt < attempts) {
      console.log(
        `  ${name}@${version}: not visible yet, retrying in ${delaySeconds}s (${attempt}/${attempts})`,
      );
      tryRun('sleep', [String(delaySeconds)]);
    }
  }
  return false;
}

/** Whether a GitHub release exists for a tag. */
function releaseExists(tag) {
  const result = tryRun('gh', ['release', 'view', tag, '--json', 'tagName']);
  return result.ok;
}

// --- The release plan (pending selection) ------------------------------------

function pendingArtifacts() {
  const tags = existingTags();
  const pending = [];
  for (const artifact of registry.artifacts) {
    if (!artifact.sourceVersion) continue;
    const version = readSourceVersion(artifact);
    if (artifact.publishedPointer) {
      const pointerPath = join(ROOT, artifact.publishedPointer);
      if (!existsSync(pointerPath)) {
        pending.push({ artifact, version, reason: 'no published pointer' });
        continue;
      }
      const pointer = readJson(artifact.publishedPointer);
      const order = compare(version, pointer.version);
      if (order < 0)
        throw new Error(
          `${artifact.id}: source ${version} older than published ${pointer.version}`,
        );
      if (order > 0)
        pending.push({
          artifact,
          version,
          reason: `source ${version} > published ${pointer.version}`,
        });
    } else if (artifact.kind === 'npm' && artifact.name) {
      const [filePath] = artifact.sourceVersion.split('#/');
      if (readJson(filePath).private === true) {
        console.warn(`  ${artifact.id}: manifest is private, skipped (not publishable)`);
        continue;
      }
      if (!npmVersionExists(artifact.name, version)) {
        pending.push({ artifact, version, reason: 'not on npm' });
      }
    } else if (!tags.has(tagOf(artifact, version))) {
      pending.push({ artifact, version, reason: 'no tag' });
    }
  }
  return pending;
}

// --- Pointer publication (monotonic) ------------------------------------------

function publishPointer(artifact, version, bundleSha256, bundleUrl, generatedFile = null) {
  if (!artifact.publishedPointer) throw new Error(`${artifact.id} has no published pointer`);
  const pointerPath = join(ROOT, artifact.publishedPointer);
  const existing = existsSync(pointerPath) ? readJson(artifact.publishedPointer) : null;

  if (existing) {
    const order = compare(version, existing.version);
    if (order < 0)
      throw new Error(`Refusing to roll back: ${version} older than published ${existing.version}`);
    if (order === 0) {
      if (existing.bundle?.sha256 === bundleSha256) {
        console.log(`  ${artifact.id}: pointer already at ${version} with the same hash, skipped`);
        return false;
      }
      throw new Error(`Integrity conflict: ${version} already published with a different hash`);
    }
  }

  let next;
  if (generatedFile) {
    // The core's pack script generated the release file next to the bundle:
    // it carries the highlights, the notes and the platform/runtime the
    // bundle was built for. Once the release is verified, it becomes the
    // pointer.
    next = JSON.parse(readFileSync(generatedFile, 'utf-8'));
  } else {
    const [sourceFile] = artifact.sourceVersion.split('#/');
    // The core has no source manifest of its own: on the recovery path (no
    // pack ran) its published pointer is the template, so its notes and
    // highlights survive. Apps spread their source manifest.
    const source = artifact.kind === 'core' && existing ? existing : readJson(sourceFile);
    next = {
      ...source,
      version,
      ...(artifact.kind === 'core' ? {} : { format: existing?.format ?? 1 }),
      platform: existing?.platform ?? version,
      runtime: existing?.runtime ?? 1,
      bundle: { url: bundleUrl ?? existing?.bundle?.url ?? '', sha256: bundleSha256 },
    };
  }
  if (dryRun) {
    console.log(`  [dry-run] would update ${artifact.publishedPointer} to ${version}`);
    return true;
  }
  writeFileSync(pointerPath, JSON.stringify(next, null, 2) + '\n');
  console.log(`  ${artifact.id}: pointer updated to ${version}`);
  return true;
}

// --- Phase: npm ----------------------------------------------------------------

function publishNpm(pending) {
  const npmPending = pending.filter(({ artifact }) => artifact.kind === 'npm' && artifact.name);
  if (!npmPending.length) {
    console.log('npm: nothing pending');
    return;
  }
  // Topological order: dependencies first.
  const packages = scanWorkspace(ROOT);
  const { graph } = buildGraph(packages);
  const order = topologicalOrder(graph);
  const rank = new Map(order.map((name, index) => [name, index]));
  npmPending.sort((a, b) => (rank.get(a.artifact.name) ?? 0) - (rank.get(b.artifact.name) ?? 0));

  console.log(`npm: ${npmPending.length} package(s) to publish`);
  for (const { artifact, version } of npmPending) {
    if (npmVersionExists(artifact.name, version)) {
      console.log(`  ${artifact.name}@${version}: already on npm, skipped`);
      continue;
    }
    const [filePath] = artifact.sourceVersion.split('#/');
    const pkgDir = dirname(join(ROOT, filePath));
    console.log(`  publishing ${artifact.name}@${version} from ${pkgDir}`);
    if (dryRun) {
      console.log(`  [dry-run] pnpm --filter ${artifact.name}... run --if-present build`);
      console.log(`  [dry-run] pnpm --dir ${pkgDir} publish --provenance --access public`);
      continue;
    }
    // The runner is a fresh checkout: dist/ exists only when the package builds
    // it. Build the package and its workspace dependencies right before packing
    // (pending packages are already ordered topologically). Packages without a
    // build script (static files, e.g. tsconfig) publish as-is.
    run('pnpm', ['--filter', `${artifact.name}...`, 'run', '--if-present', 'build']);
    // pnpm publish packs and publishes; --provenance attests the build (trusted
    // publishing exchanges the workflow's OIDC token, no npm token needed).
    run('pnpm', [
      '--dir',
      pkgDir,
      'publish',
      '--provenance',
      '--access',
      'public',
      '--no-git-checks',
    ]);
    if (!waitForNpmVersion(artifact.name, version)) {
      throw new Error(`${artifact.name}@${version} not visible on npm after publishing`);
    }
    ensureTag(tagOf(artifact, version));
    console.log(`  ${artifact.name}@${version}: published and tagged`);
  }
}

// --- Phase: bundles (apps + core) ------------------------------------------------

function publishBundles(pending) {
  const bundlePending = pending.filter(
    ({ artifact }) => artifact.kind === 'app' || artifact.kind === 'core',
  );
  if (!bundlePending.length) {
    console.log('bundles: nothing pending');
    return;
  }
  const tags = existingTags();
  console.log(`bundles: ${bundlePending.length} artifact(s) to release`);
  for (const { artifact, version } of bundlePending) {
    const tag = tagOf(artifact, version);
    const packFolder = join(ROOT, artifact.packFolder);
    const bundleName =
      artifact.kind === 'core'
        ? `ismou-core-${version}.tar.gz`
        : `ismou-${artifact.id}-${version}.tar.gz`;

    if (tags.has(tag) && releaseExists(tag)) {
      console.log(`  ${artifact.id}@${version}: tag and release exist, verifying pointer`);
      // Recovery: the release exists but the pointer may not have moved. Read the
      // asset's digest from the release and complete the pointer only.
      const asset = tryRun('gh', [
        'release',
        'view',
        tag,
        '--json',
        'assets',
        '-q',
        `.assets[] | select(.name == "${bundleName}") | .digest`,
      ]);
      const digest = asset.stdout.trim().replace(/^sha256:/, '');
      if (digest && /^[0-9a-f]{64}$/.test(digest)) {
        const url = `https://github.com/ismou-workspace/ismou/releases/download/${tag}/${bundleName}`;
        publishPointer(artifact, version, digest, url);
      } else {
        console.log(
          `  ${artifact.id}@${version}: release exists but asset digest unreadable, skipped`,
        );
      }
      continue;
    }

    console.log(`  building ${artifact.id}@${version}`);
    // Build the artifact's packages, then pack the bundle.
    run('pnpm', ['--dir', packFolder, '--recursive', '--if-present', 'build']);
    const outFolder = join(packFolder, 'dist');
    if (artifact.kind === 'core') {
      const base = `https://github.com/ismou-workspace/ismou/releases/download/${tag}`;
      run('node', [
        join(packFolder, 'api/scripts/pack-core.mjs'),
        outFolder,
        '--bundle-base',
        base,
        '--notes',
        `https://github.com/ismou-workspace/ismou/releases/tag/${tag}`,
      ]);
    } else {
      run('pnpm', ['--dir', join(packFolder, 'api'), 'package']);
    }
    const bundleFile = join(outFolder, bundleName);
    if (dryRun) {
      console.log(
        `  [dry-run] would tag ${tag}, create the GitHub release with ${bundleName}, verify, then move the pointer`,
      );
      continue;
    }
    if (!existsSync(bundleFile)) throw new Error(`Bundle not found: ${bundleFile}`);
    const sha256 = sha256Of(bundleFile);

    // The immutable output first: tag + GitHub release + asset. The tag must
    // be on the remote before the release: --verify-tag checks it there.
    ensureTag(tag);
    run('gh', [
      'release',
      'create',
      tag,
      bundleFile,
      '--title',
      `${artifact.id} ${version}`,
      '--verify-tag',
    ]);
    // Verify the asset is downloadable and matches before the pointer moves.
    const download = tryRun('gh', [
      'release',
      'download',
      tag,
      '--pattern',
      bundleName,
      '--dir',
      '/tmp/ismou-verify',
      '--clobber',
    ]);
    if (!download.ok) throw new Error(`${artifact.id}: release asset verification failed`);
    const verified = sha256Of(join('/tmp/ismou-verify', bundleName));
    if (verified !== sha256) throw new Error(`${artifact.id}: asset hash mismatch after upload`);

    // Only now may the published pointer move. For the core, the release file
    // the pack script generated next to the bundle becomes the pointer.
    const url = `https://github.com/ismou-workspace/ismou/releases/download/${tag}/${bundleName}`;
    publishPointer(
      artifact,
      version,
      sha256,
      url,
      artifact.kind === 'core' ? join(outFolder, 'ismou-release.json') : null,
    );
    console.log(`  ${artifact.id}@${version}: released (sha256 ${sha256.slice(0, 12)}…)`);
  }
}

// --- Phase: extensions -------------------------------------------------------------

function publishExtensions(pending) {
  const extensionPending = pending.filter(({ artifact }) => artifact.kind === 'extension');
  if (!extensionPending.length) {
    console.log('extensions: nothing pending');
    return;
  }
  const tags = existingTags();
  console.log(`extensions: ${extensionPending.length} artifact(s) to release`);
  for (const { artifact, version } of extensionPending) {
    const tag = tagOf(artifact, version);
    // The extension's folder is the directory of its source version file.
    const [sourceFile] = artifact.sourceVersion.split('#/');
    const packFolder = join(ROOT, dirname(sourceFile));

    if (tags.has(tag) && releaseExists(tag)) {
      console.log(`  ${artifact.id}@${version}: tag and release exist, skipped`);
      continue;
    }

    console.log(`  building ${artifact.id}@${version}`);
    // Build the extension for every browser, then pack the distributable zips.
    run('pnpm', ['--dir', packFolder, 'build']);
    run('pnpm', ['--dir', packFolder, 'zip']);

    const outFolder = join(packFolder, '.output');
    const zips = existsSync(outFolder)
      ? readdirSync(outFolder)
          .filter((f) => f.endsWith('.zip'))
          .sort()
      : [];
    if (!zips.length) throw new Error(`No zips found in ${outFolder}`);

    if (dryRun) {
      console.log(
        `  [dry-run] would tag ${tag}, create the GitHub release with ${zips.join(', ')}`,
      );
      continue;
    }

    const zipPaths = zips.map((z) => join(outFolder, z));

    // The immutable output first: tag + GitHub release + assets. The tag must
    // be on the remote before the release: --verify-tag checks it there.
    ensureTag(tag);
    run('gh', [
      'release',
      'create',
      tag,
      ...zipPaths,
      '--title',
      `${artifact.id} ${version}`,
      '--verify-tag',
    ]);

    // Verify every asset is downloadable before recording the release.
    for (const zip of zips) {
      const download = tryRun('gh', [
        'release',
        'download',
        tag,
        '--pattern',
        zip,
        '--dir',
        '/tmp/ismou-verify',
        '--clobber',
      ]);
      if (!download.ok) {
        throw new Error(`${artifact.id}: release asset ${zip} verification failed`);
      }
    }

    console.log(`  ${artifact.id}@${version}: released (${zips.length} zips)`);
  }
}

// --- Phase: images -----------------------------------------------------------------

function publishImages(pending) {
  const imagePending = pending.filter(
    ({ artifact }) =>
      artifact.imageRepository && (artifact.kind === 'app' || artifact.kind === 'core'),
  );
  if (!imagePending.length) {
    console.log('images: nothing pending');
    return;
  }
  console.log(`images: ${imagePending.length} image(s) to publish`);
  for (const { artifact, version } of imagePending) {
    const repo = artifact.imageRepository;
    const dockerfile =
      artifact.kind === 'core' ? 'core/Dockerfile' : `apps/${artifact.id}/Dockerfile`;
    const versioned = `${repo}:${version}`;
    const latest = `${repo}:latest`;
    console.log(`  building ${artifact.id} image ${versioned}`);
    run('docker', ['build', '-f', dockerfile, '-t', versioned, '-t', latest, '.']);
    // The versioned tag is immutable output: push it, health-check, then move latest.
    run('docker', ['push', versioned]);
    if (dryRun) {
      console.log(
        `  [dry-run] would health-check ${versioned}, then push ${latest} only if healthy`,
      );
      continue;
    }
    const health = tryRun('docker', [
      'run',
      '--rm',
      '-d',
      '--name',
      `ismou-health-${artifact.id}`,
      '-e',
      'PUBLIC_URL=http://localhost:8080',
      versioned,
    ]);
    if (health.ok) {
      // Give the server a moment, then check the health endpoint through docker's healthcheck.
      const status = tryRun('docker', [
        'inspect',
        '--format',
        '{{.State.Health.Status}}',
        `ismou-health-${artifact.id}`,
      ]);
      tryRun('docker', ['rm', '-f', `ismou-health-${artifact.id}`]);
      if (status.ok && !status.stdout.includes('unhealthy')) {
        run('docker', ['push', latest]);
        console.log(`  ${artifact.id}: ${versioned} pushed, latest moved`);
      } else {
        console.log(
          `  ${artifact.id}: health check not healthy, latest NOT moved (versioned tag kept)`,
        );
      }
    } else {
      console.log(`  ${artifact.id}: container did not start, latest NOT moved`);
    }
  }
}

// --- Pointer-only mode (kept for recovery) -------------------------------------------

function pointerMode() {
  const artifactId = flagValue('--pointer');
  const artifact = artifactById.get(artifactId);
  if (!artifact) throw new Error(`Unknown artifact ID: ${artifactId}`);
  const sha256 = flagValue('--bundle-sha256');
  if (!sha256 || !/^[0-9a-f]{64}$/.test(sha256)) {
    throw new Error('--bundle-sha256 must be 64 lowercase hex characters');
  }
  const version = readSourceVersion(artifact);
  publishPointer(artifact, version, sha256, flagValue('--bundle-url'));
}

// --- Main ----------------------------------------------------------------------------

// The plan the workflow's plan step wrote (release-plan.json at the root):
// the pending list as it was before any phase moved a pointer. Falls back
// to a fresh computation outside the workflow.
function planPending() {
  const planFile = join(ROOT, 'release-plan.json');
  if (!existsSync(planFile)) return pendingArtifacts();
  return JSON.parse(readFileSync(planFile, 'utf-8'))
    .map(({ id, version }) => ({ artifact: artifactById.get(id), version }))
    .filter(({ artifact }) => artifact);
}

// The version the published pointer currently names.
function publishedVersion(artifact) {
  if (!artifact.publishedPointer) throw new Error(`${artifact.id} has no published pointer`);
  return readJson(artifact.publishedPointer).version;
}

try {
  if (args.includes('--pointer')) {
    pointerMode();
  } else if (command === 'plan') {
    const pending = pendingArtifacts();
    const out = pending.map(({ artifact, version, reason }) => ({
      id: artifact.id,
      kind: artifact.kind,
      version,
      tag: tagOf(artifact, version),
      reason,
    }));
    if (jsonOutput) console.log(JSON.stringify(out, null, 2));
    else {
      console.log(`Pending: ${out.length}`);
      out.forEach((a) => {
        console.log(`  - ${a.id}@${a.version} (${a.reason})`);
      });
    }
  } else if (command === 'npm') {
    publishNpm(pendingArtifacts());
  } else if (command === 'bundles') {
    publishBundles(pendingArtifacts());
  } else if (command === 'extensions') {
    publishExtensions(pendingArtifacts());
  } else if (command === 'images') {
    // The workflow runs the phases as separate steps: by images time the
    // bundles phase has already moved the pointers, so recomputing the
    // pending list would find nothing. Read the plan the plan step wrote
    // instead. --artifact <id> publishes the image of what the pointer
    // currently names (recovery, workflow_dispatch).
    const only = flagValue('--artifact');
    if (only) {
      const artifact = artifactById.get(only);
      if (!artifact) throw new Error(`Unknown artifact ID: ${only}`);
      publishImages([{ artifact, version: publishedVersion(artifact) }]);
    } else {
      publishImages(planPending());
    }
  } else if (command === 'all') {
    const pending = pendingArtifacts();
    publishNpm(pending);
    publishBundles(pending);
    publishExtensions(pending);
    publishImages(pending);
  } else {
    console.error(
      'Usage: node tools/release/publish.mjs <plan|npm|bundles|extensions|images|all> [--dry-run] [--json]',
    );
    console.error(
      '       node tools/release/publish.mjs --pointer <id> --bundle-sha256 <hex> [--bundle-url <url>]',
    );
    process.exit(1);
  }
} catch (error) {
  console.error(`Error: ${error.message}`);
  process.exit(1);
}
