/**
 * Workspace dependency graphs for the release planner.
 *
 * Two graphs are built from the same scan:
 * - the verification graph: every workspace package, internal edges resolved through the
 *   workspace, used to compute what a change must verify (reverse transitive closure);
 * - the release graph: publishable artifacts only (from artifacts.json), with runtime
 *   artifacts and their contracts as separate nodes, used to select releases.
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

/** Recursively collects every package.json outside node_modules and .git. */
export function scanWorkspace(root, dirs = ['packages', 'core', 'apps']) {
  const packages = [];
  const visit = (dir) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir)) {
      if (entry.startsWith('.') || entry === 'node_modules' || entry === 'dist') continue;
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) visit(full);
      else if (entry === 'package.json') {
        try {
          const pkg = JSON.parse(readFileSync(full, 'utf-8'));
          if (pkg.name) {
            packages.push({
              name: pkg.name,
              version: pkg.version ?? null,
              private: pkg.private === true,
              path: relative(root, full),
              dir: relative(root, dir),
              dependencies: {
                ...pkg.dependencies,
                ...pkg.devDependencies,
                ...pkg.peerDependencies,
                ...pkg.optionalDependencies,
              },
            });
          }
        } catch {
          // Unparseable manifests are reported by the packaging check, not here.
        }
      }
    }
  };
  for (const dir of dirs) visit(join(root, dir));
  return packages;
}

/**
 * Builds the internal dependency graph: name → names of workspace packages it depends on.
 * Returns { graph, reverse, unresolved } where unresolved lists internal-looking references
 * (same scope) that match no workspace package.
 */
export function buildGraph(packages, scope = '@ismou-workspace/') {
  const names = new Set(packages.map((p) => p.name));
  const graph = new Map();
  const reverse = new Map();
  const unresolved = [];
  for (const pkg of packages) {
    const edges = new Set();
    for (const [dep, range] of Object.entries(pkg.dependencies)) {
      if (!dep.startsWith(scope)) continue;
      if (!names.has(dep)) {
        unresolved.push({ from: pkg.name, dep, range });
        continue;
      }
      if (dep === pkg.name) continue;
      edges.add(dep);
      if (!reverse.has(dep)) reverse.set(dep, new Set());
      reverse.get(dep).add(pkg.name);
    }
    graph.set(pkg.name, edges);
  }
  return { graph, reverse, unresolved };
}

/** The reverse transitive closure: every package that depends on `name`, directly or not. */
export function dependentsClosure(reverse, name) {
  const seen = new Set();
  const queue = [...(reverse.get(name) ?? [])];
  while (queue.length) {
    const next = queue.shift();
    if (seen.has(next)) continue;
    seen.add(next);
    queue.push(...(reverse.get(next) ?? []));
  }
  return seen;
}

/** Finds a dependency cycle, returning the complete path (e.g. a → b → a), or null. */
export function findCycle(graph) {
  const state = new Map(); // name → 'visiting' | 'done'
  const stack = [];
  const visit = (name) => {
    state.set(name, 'visiting');
    stack.push(name);
    for (const dep of graph.get(name) ?? []) {
      if (state.get(dep) === 'visiting') {
        return [...stack.slice(stack.indexOf(dep)), dep];
      }
      if (!state.get(dep)) {
        const cycle = visit(dep);
        if (cycle) return cycle;
      }
    }
    stack.pop();
    state.set(name, 'done');
    return null;
  };
  for (const name of graph.keys()) {
    if (!state.get(name)) {
      const cycle = visit(name);
      if (cycle) return cycle;
    }
  }
  return null;
}

/** Topological order (dependencies first). Throws with the cycle path on a cycle. */
export function topologicalOrder(graph) {
  const cycle = findCycle(graph);
  if (cycle) throw new Error(`Dependency cycle: ${cycle.join(' → ')}`);
  const order = [];
  const state = new Map();
  const visit = (name) => {
    if (state.get(name) === 'done') return;
    state.set(name, 'done');
    for (const dep of graph.get(name) ?? []) visit(dep);
    order.push(name);
  };
  for (const name of graph.keys()) visit(name);
  return order;
}
