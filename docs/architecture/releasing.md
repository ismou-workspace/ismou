# Releasing

How artifacts are versioned, built, published, and pointed to. The normative plan is
[MONOREPO_IMPLEMENTATION_PLAN.md](./MONOREPO_IMPLEMENTATION_PLAN.md); this document describes
the executable behavior of the tools in `tools/release/`.

## Principles

- One source repository, independently versioned artifacts. No suite version, no suite bundle.
- Versions are decided by a human or agent running the explicit bump command, never parsed
  from commit messages. Conventional Commits are enforced (commitlint, in CI) for history and
  changelogs only.
- Hand-written desired state is separate from generated published state:
  - apps: `apps/<id>/ismou-app.source.json` (hand-written) → `apps/<id>/ismou-app.json`
    (generated pointer, what the marketplace reads);
  - core: `core/package.json` (hand-written version) + `core/highlights.json` →
    `core/ismou-release.json` (generated pointer).
- A version bump edits only the hand-written source. The published pointer moves only after
  the immutable outputs (npm versions, GitHub release assets, image tags) exist and verify.

## Commands

```sh
pnpm release:bump <artifact-id> <patch|minor|major> [...more]  # bump source versions
pnpm release:plan [--json]                                      # read-only plan
pnpm release:check                                              # validate, exit 1 on error
pnpm boundaries:check                                           # cross-app dependency rules
pnpm packaging:check                                            # registry consistency
node tools/release/publish.mjs --pointer <id> --bundle-sha256 <hex> [--bundle-url <url>]
```

## Version bumping (`tools/release/bump.mjs`)

`release:bump` updates the source version files and propagates to dependents:

- a changed runtime dependency always patch-bumps affected runtime artifacts (apps, core,
  the Pass extension), even when its semver range still accepts it — bundles contain
  dependency code;
- a public npm dependent is bumped only when the dependency bump breaks its caret range
  (`^1.2.0` accepts `1.3.0`; `^0.2.3` does not accept `0.3.0`);
- bumping `@ismou-workspace/contracts` updates `PLATFORM_VERSION` in
  `packages/contracts/src/platform.ts` atomically (a test checks the equality).

The command prints the complete direct and dependent release set. Review the full diff
before committing. Example: `release:bump mail-contracts minor` patch-bumps Mail and every
runtime whose graph edge declares a dependency on mail-contracts (Calendar, Contacts,
Google, DAV), and nothing else.

Internal dependencies use the `workspace:^` protocol; pnpm resolves them to the local
sources in development and to exact semver ranges in packed manifests. No `file:` overrides.

## Pending release selection (`tools/release/plan.mjs`)

The planner never selects a release merely because npm lacks a version. For each registered
artifact it compares the desired source version with the published pointer (apps, core) or
the artifact-qualified git tag (npm packages):

- same version, identical state: no release;
- newer source, no completed pointer/tag: pending;
- source older than published: error — never roll back;
- same version, different bundle hash: integrity conflict — fails closed.

Baseline tags are seeded at cutover so the first ordinary push does not release every
imported artifact.

## Publishing (`tools/release/publish.mjs`)

Every phase is idempotent — existing npm versions, tags, releases, assets and pointers are
verified and skipped, never recreated — and supports `--dry-run`:

```sh
node tools/release/publish.mjs plan [--json]     # pending artifacts (read-only)
node tools/release/publish.mjs npm               # pending npm packages, topological order
node tools/release/publish.mjs bundles           # app/core bundles + GitHub releases + pointers
node tools/release/publish.mjs images            # images: versioned tag, health, then latest
node tools/release/publish.mjs all               # npm, then bundles, then images
```

- **npm**: pending packages publish in topological order with `pnpm publish --provenance`.
  Trusted publishing exchanges the workflow's OIDC token (`id-token: write`); no npm token
  is held anywhere. Each package's trusted publisher on npmjs.com binds it to owner
  `ismou-workspace`, repository `ismou`, workflow `release.yml`.
- **bundles**: the artifact builds, packs, and gets its artifact-qualified tag and GitHub
  release. The uploaded asset's hash is verified by download before the published pointer
  moves — a core or app never advertises a version whose bundle is not verified. Recovery
  (tag and release exist, pointer did not move) completes only the pointer, reading the
  asset digest from the existing release.
- **images**: the versioned tag pushes first; `latest` moves only after the container
  starts and its health check passes. A failed health check keeps `latest` in place.

The release workflow (`.github/workflows/release.yml`) runs these phases on `main` under
a concurrency lock, with `contents: write` for pointer commits (direct-push mode, bounded
rebase retries on non-fast-forward) and `packages: write` for GHCR. Pointer-only commits
are excluded from its triggers. A manual `workflow_dispatch` accepts an exact SHA for
recovery.

## Pointer publication (monotonic)

The pointer publisher updates only the generated pointer file owned by the artifact:

1. aborts if the published pointer is already newer (never rolls back);
2. skips an identical pointer (same version, same hash);
3. rejects the same version with a different hash (integrity conflict);
4. otherwise writes the new pointer from the hand-written source plus the packed fields.

In CI, the release workflow revalidates the plan on the exact reviewed SHA, builds artifacts
independently, publishes npm packages in topological order, verifies immutable outputs
before moving any pointer, and moves mutable `latest` tags only after every required output
for the channel succeeds. Pointer-only changes are excluded from release triggers.

## Docker

Image builds use the monorepo root as context:

```sh
docker build -f apps/notes/Dockerfile -t ghcr.io/ismou-workspace/notes .
docker build -f core/Dockerfile -t ghcr.io/ismou-workspace/core .
```

Each artifact's `.dockerignore` (next to its Dockerfile) keeps the workspace skeleton
(every `package.json`, so the frozen lockfile matches) and the sources of the artifact's
dependency closure — shared packages, every app's public contracts, and the artifact
itself — and excludes everything else. The runtime stage keeps its minimal allowlist:
an app receives only its own runtime artifacts; core receives its production modules,
launcher, migrations, web build, and `version.json`.

## Marketplace and core-update URLs

Built-in app repositories and the core release repository point at the monorepo folders
(`https://github.com/ismou-workspace/ismou/tree/main/apps/<id>` and `.../tree/main/core`),
read through the existing GitHub folder URL support. Bundle URLs name the artifact-
qualified GitHub releases.

Update detection is monotonic (marketplace service `offerStatus`): an update is offered
only when the offered version is later than the installed one and the bundle hash differs.
A stale older pointer is ignored; the same version with a different hash is an integrity
conflict, refused and surfaced. This applies to normal updates, automatic compatibility
recovery, and core-update planning.

Setup defaults are opt-in: `core/web/src/sign-in/pages/setup-apps.page.tsx` holds a
positive `TICKED` allowlist; any app not listed is unticked at setup. Source existence,
marketplace listing, setup selection, and installation are independent decisions.

## Caches, approvals, and known pre-existing issues

- Marketplace listings and core releases are cached in memory (`LISTING_TTL_MS`, five
  minutes; `?fresh=true` reads again). A release becoming available is not an instantaneous
  fleet update: normal app and core updates keep their administrator gates.
- Pre-existing issue, not fixed by this migration: the marketplace app process does not
  have the core launcher's automatic rollback. A app version that fails to start stays
  failed until an administrator acts; only the core's own updates roll back automatically.
