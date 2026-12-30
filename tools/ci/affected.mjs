#!/usr/bin/env node
/**
 * Affected packages for a push: what a change must verify.
 *
 * Maps the changed files to their workspace package (longest directory prefix),
 * then takes the reverse transitive closure — a change must verify the package
 * and everything that depends on it. Files outside every package (root configs,
 * workflows, tools) affect everything; the generated published pointers affect
 * no code and are ignored (the release plan check validates them).
 *
 * Writes AFFECTED_MODE (all|some|none), PNPM_FILTERS and NEEDS_PLAYWRIGHT to
 * $GITHUB_ENV when run in a workflow, and prints them otherwise.
 *
 * Usage: node tools/ci/affected.mjs [--before <sha>] [--after <sha>]
 */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildGraph, dependentsClosure, scanWorkspace } from '../release/graph.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');

const args = process.argv.slice(2);
const flagValue = (flag) => {
  const index = args.indexOf(flag);
  return index !== -1 ? args[index + 1] : undefined;
};

const git = (commandArgs) =>
  execFileSync('git', commandArgs, {
    cwd: ROOT,
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();

function finish(result, reason) {
  const lines = [
    `AFFECTED_MODE=${result.mode}`,
    `PNPM_FILTERS=${result.filters}`,
    `NEEDS_PLAYWRIGHT=${result.playwright ? '1' : '0'}`,
  ];
  console.log(`affected: ${reason}`);
  if (result.names) console.log(`affected: ${result.names.join(', ')}`);
  const output = lines.join('\n') + '\n';
  if (process.env.GITHUB_ENV) {
    execFileSync('tee', ['-a', process.env.GITHUB_ENV], { input: output });
  } else {
    process.stdout.write(output);
  }
}

function main() {
  const before = flagValue('--before');
  const after = flagValue('--after') ?? 'HEAD';

  // Everything must be verified whenever the diff is unreadable: the safe answer.
  const all = (reason) =>
    finish({ mode: 'all', filters: '', playwright: true, names: null }, reason);

  let changed;
  if (!before) return all('no before SHA (workflow_dispatch)');
  try {
    git(['cat-file', '-e', before]);
    changed = git(['diff', '--name-only', before, after]).split('\n').filter(Boolean);
  } catch {
    return all('before SHA unavailable (first push or force-push)');
  }

  const packages = scanWorkspace(ROOT);
  const { reverse } = buildGraph(packages);

  // The generated pointers name releases; they change no code. The release plan
  // check, which always runs, validates them.
  const registry = JSON.parse(readFileSync(join(ROOT, 'tools/release/artifacts.json'), 'utf-8'));
  const pointers = new Set(registry.artifacts.map((a) => a.publishedPointer).filter(Boolean));

  const byDir = packages
    .map((p) => ({ name: p.name, dir: p.dir }))
    .sort((a, b) => b.dir.length - a.dir.length); // longest prefix first

  const changedPackages = new Set();
  let rootChange = false;
  for (const file of changed) {
    if (pointers.has(file)) continue;
    const pkg = byDir.find((p) => file.startsWith(`${p.dir}/`));
    if (pkg) changedPackages.add(pkg.name);
    else rootChange = true;
  }

  if (rootChange) return all('files outside every package changed');

  if (!changedPackages.size) {
    return finish({ mode: 'none', filters: '', playwright: false, names: [] }, 'no code changed');
  }

  const affected = new Set(changedPackages);
  for (const name of changedPackages) {
    for (const dependent of dependentsClosure(reverse, name)) affected.add(dependent);
  }

  const names = [...affected].sort();
  finish(
    {
      mode: 'some',
      filters: names.map((name) => `--filter ${name}`).join(' '),
      playwright: names.includes('@ismou-workspace/playground'),
      names,
    },
    `${changedPackages.size} changed, ${names.length} to verify`,
  );
}

main();
