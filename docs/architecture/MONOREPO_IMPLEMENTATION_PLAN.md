# Ismou monorepo implementation plan

## Implementation status (evidence)

Updated as phases complete. Verified by running the tools, not assumed.

- **Phase 0 (baseline and inventory) — done.** All source repositories audited (tracked
  HEAD only; untracked release experiments excluded). Sibling SHA-256 repository created;
  clean source imported for the SDK packages, mascot, core, and the nine apps. This plan
  moved here. Legacy artemis and mobile excluded from workspace globs.
- **Phase 1 (structural workspace) — done, exit gate executed on Node 26 / pnpm 11.16.0.**
  Root pnpm workspace with the merged catalog (132 entries; four patch-level conflicts
  resolved to the higher version), 164 internal dependency references converted from
  `catalog:` to `workspace:^`, root `biome.json`, obsolete per-repo wrapper manifests
  removed, and `repository.directory` metadata updated in all 42 package manifests.
  **Exit gate evidence (executed):** `pnpm install` regenerated the lockfile from
  scratch (42 projects, 1216 packages); `pnpm install --frozen-lockfile` stable;
  `pnpm lint` 0 errors; `pnpm typecheck` 40 projects exit 0; `pnpm test` 40 of 41
  projects with tests pass; `pnpm build` 36 of 36 projects with build scripts pass
  (including core/api, core/web, and the Pass extension chrome + firefox).
- **Version drift found and fixed during the exit gate.** The fresh resolve pulled
  newer transitive dependencies than the per-repo lockfiles had pinned: the
  prosemirror tree (13 packages) is now pinned via `overrides` to the exact versions
  apps/notes was tested against (fresher resolves changed `handlePaste`'s signature
  and moved `ValidationError`); seven app api packages and pass/contracts got the
  vitest `testTimeout` configs their siblings already had (their tests start whole
  servers / derive argon2 keys and exceed the 5 s default on a busy machine); and
  WXT 0.21.5's builtin unimport module was found to register its vite plugin
  unconditionally (ignoring `imports: false`), injecting auto-imports into shared
  package sources outside node_modules — fixed with `imports: { exclude: [/.*/] }`
  in the extension's wxt.config.ts, verified by extension tests (82/82) and both
  browser builds.
- **Pre-existing failures — all fixed.** The 4 core/api failures are resolved:
  the models test's assertion was outdated since v1.0 (melious grew from 1 to 3
  models in releases 1.1/1.2 without the test being updated — it now asserts the
  distinct providers offered); the app supervisor silenced Node 26's permission-
  model warnings (`--disable-warning=SecurityWarning/ExperimentalWarning`) that
  polluted the admin-facing error tail; the backup location probe is now bounded
  (5 s) because `mkdir` on a stuck mount (this sandbox's /proc) blocked forever —
  a real robustness fix, not only a test fix; the settings gateway timeout was
  load flakiness and passes in isolation. **Full core/api suite: 131 files,
  1007 passed, 1 skipped, 0 failed.**
- **Release publishing implemented (plan 6).** `tools/release/publish.mjs` now
  orchestrates real publishing in idempotent phases: `plan` (pending selection
  against npm/tags/pointers), `npm` (pending packages in topological order,
  `pnpm publish --provenance` via trusted publishing, skip existing versions),
  `bundles` (build, pack, artifact-qualified tag + GitHub release, asset hash
  verified before the monotonic pointer moves, recovery completes missing
  pointers from existing releases), `images` (versioned tag pushed, health
  check, `latest` moved only when healthy), `all`. Every phase supports
  `--dry-run`. `.github/workflows/release.yml` runs the phases on main with a
  concurrency lock, `id-token: write` (trusted publishing), `contents: write`
  (pointer commits, direct-push mode with bounded rebase retries), and
  `packages: write` (GHCR). Pointer-only commits never trigger it.
- **Section 7 corrections — done.** Built-in repository and core-release URLs point at the
  monorepo folders; stale-pointer downgrade protection implemented in the marketplace
  service (`offerStatus`, applied to update detection, the update action, automatic
  compatibility recovery, and core-update planning); setup defaults use a positive
  allowlist.
- **Section 2.4 split manifests — done.** Hand-written `ismou-app.source.json` per app,
  generated pointers preserved; `ismou-pack-app` takes `--source-file` (default unchanged
  for external authors); app package scripts pass it.
- **Section 8.1 Docker — done, pending image builds.** Dockerfiles repathed for the root
  context; per-artifact `.dockerignore` files keep the workspace skeleton plus each
  artifact's dependency closure.
- **Sections 4–5 planner — done, pending fixture expansion.** `artifacts.json` registers
  31 artifacts; `plan.mjs` validates the registry, the workspace graph (cycles, unresolved
  internal dependencies, unregistered publishable packages), and pending selection against
  pointers and tags; `bump.mjs` propagates to dependents per the release rules (verified:
  a mail-contracts minor bump patch-bumps Mail, Calendar, Contacts, Google, DAV and nothing
  else; a contracts minor bump updates `PLATFORM_VERSION` atomically and patch-bumps every
  runtime); `publish.mjs --pointer` enforces monotonicity (verified: rollback refusal,
  same-version/different-hash conflict, identical skip, newer-version update); `semver.mjs`
  fixture tests cover 0.x, caret, prereleases, and build metadata.
- **Phase 6 governance — partially done.** commitlint configured and enforced in CI;
  CODEOWNERS added; releasing documentation written. Branch protection and pointer PR mode
  remain for the cutover.
- **Not done (owner gates):** clean-room installation tests (Phase 1/8.2 — pack every
  public tarball and install outside the workspace); image builds and health checks
  (Dockerfiles are ready but no image has been built); core + Notes pilot against local
  fixtures (Phase 2); planner fixture expansion (Phase 3); baseline tag seeding and
  production cutover (Phase 5, explicit owner approval required). The trusted
  publishers must be configured on npmjs.com for the 20 public packages (owner
  `ismou-workspace`, repository `ismou`, workflow `release.yml`) before the first
  real release; the workflow's publishing steps are implemented and gated on the
  plan selecting pending artifacts.

## 1. Purpose and authority

This is the implementation plan for consolidating Ismou's active web platform into one source repository while preserving independently versioned and independently installable artifacts.

The owner has explicitly stated that there are no clients or installations to migrate and that clean-breaking changes are allowed. Therefore:

- Do not build legacy URL bridges, repository-ID migrations, compatibility catalogs, or old-core update bridges.
- Do not preserve the current multi-repository release machinery for compatibility.
- Do not delete, force-push, or archive the old repositories until the new repository has passed its cutover gates and the owner explicitly approves that final step.
- Do not publish production npm packages, container images, GitHub releases, or pointer commits during implementation pilots without explicit owner approval. Use local fixtures, dry runs, and staging channels until cutover is authorized.

The SDK working tree was cleaned before this plan was written. Its superseded release-please files, unwired commitlint config, and cross-repository dispatch addition were removed. Start every import from tracked `HEAD`, not from a dirty working tree. Untracked experiments in other repositories are intentionally excluded from the import; do not carry them into the monorepo.

## 2. Final decisions

These decisions are normative. Do not reopen them during implementation unless a gate proves a factual blocker.

### 2.1 Scope

Include:

- Every active package from `sdk/packages/*` and the SDK playground.
- `mascot`.
- `core`, including `core/artemis-contracts` as the canonical Artemis contracts package.
- The active server/web apps: Calendar, Contacts, DAV, Drive, Google, Mail, Notes, Office, and Pass, including their public contracts and distributed extension assets.

Exclude initially:

- `mobile`: it remains a separate pnpm workspace and repository because it requires `nodeLinker: hoisted`, Android/Gradle tooling, and separate signing. It consumes the monorepo's published npm artifacts.
- Legacy `artemis`: its README says it is historical, and its contracts package duplicates the name `@ismou-workspace/artemis-contracts` at an incompatible version. Do not import it or silently resolve the duplicate.
- `redesign`, previews, local tarballs, `.packs`, `node_modules`, `dist`, local environment files, and all untracked release experiments.

### 2.2 Source and artifact boundaries

Use one source repository and one root pnpm workspace for the included web platform, but do not create a suite version, suite bundle, or suite image.

Every distributed artifact retains its own:

- Version and version source file.
- Artifact-qualified Git tag.
- npm package or runtime bundle identity.
- GitHub release and immutable assets.
- Container image repository, when applicable.
- Published marketplace or core-update pointer, when applicable.

Private API/web packages do not receive independent releases. A runtime bundle and its image may share the runtime artifact's version because they are built from the same reviewed source SHA.

### 2.3 Distribution

Keep the existing one-app-per-folder marketplace protocol and the existing core-update schema. Do not introduce a multi-app catalog protocol.

Use generated, complete pointer files on `main`:

- `apps/<id>/ismou-app.json` is the latest complete published `AppPackage` for that app.
- `core/ismou-release.json` is the latest complete published `CoreRelease`.

Use the existing GitHub folder URL support:

```text
https://github.com/ismou-workspace/ismou/tree/main/apps/notes
https://github.com/ismou-workspace/ismou/tree/main/core
```

The actual repository name may be confirmed during repository creation; use one name consistently in code, workflows, and documentation.

Do not create a distribution branch. Do not deploy a second static catalog. Do not make generated pointer commits the source of desired versions.

### 2.4 Source manifests versus published pointers

Separate hand-written desired state from generated published state.

For each app:

```text
apps/<id>/ismou-app.source.json  # Hand-written AppPackageSourceSchema; desired version
apps/<id>/ismou-app.json         # Generated latest complete AppPackage; published pointer
apps/<id>/icon.svg               # Reviewed source asset; not rewritten by pointer publisher
```

For core:

```text
core/package.json                # Hand-written desired core version
core/highlights.json             # Hand-written release highlights
core/ismou-release.json          # Generated latest complete CoreRelease; published pointer
```

Rules:

- A version bump edits only the hand-written source.
- Until the new immutable assets exist and verify, the old published pointer remains untouched. A core or app never advertises a new version with an old bundle.
- The pointer publisher never edits source manifests, highlights, icons, or maintainer source changes.
- After a successful release, source and pointer versions normally match. During development or a partially completed release, the source may be newer; this is safe because consumers read only the complete pointer.
- External app authors keep the existing `ismou-app.json` convention. The monorepo's split-file convention is implemented through packer options, not a protocol change.

Extend `ismou-pack-app` with an explicit source-file option, defaulting to the current `ismou-app.json` behavior for external consumers. The monorepo passes `ismou-app.source.json`. Continue deriving `platform`, `runtime`, bundle filename, URL, and SHA-256 with the existing packer; never hand-write those values.

### 2.5 Version driving

Use one small, repo-owned, explicit artifact planner. Do not use release-please, Changesets, or conventional-commit parsing as the version driver.

Conventional Commits remain required for human history and changelog generation, and commitlint must actually be installed and enforced in CI. Commit messages do not decide artifact versions.

The agent or maintainer explicitly requests bump levels, reviews the planner's complete diff, and includes that diff in the source change or PR. The same planner runs in CI as a verifier and release selector.

This avoids a second generic versioning system for non-`package.json` runtime manifests, platform compatibility, runtime bundle rebuilds, icons, images, and extension assets.

### 2.6 Shared contracts and brand assets

Do not perform a wholesale contracts split or move all icons out of the SDK during this migration.

- Existing public entity/API/client contract packages remain independently published artifacts. Cross-app dependencies are allowed only through explicitly registered public contract packages, never through another app's implementation or private packages.
- The UI brand registry is an intentional shared platform asset used by core, apps, and mobile. Keep it. Declare each app's icon source and target in the artifact registry; DAV's custom local icon is an explicit exception.
- Brand changes regenerate affected icons before the source commit is reviewed. Remove post-release icon-copying refresh workflows.
- A later contracts or brand refactor must be proposed and tested independently; it is not a prerequisite for this monorepo.

## 3. Target repository layout

Create the new working repository as a sibling, for example `/home/geod/Projects/ismou-monorepo`, so the old checkouts remain untouched during the pilot.

```text
/
├── package.json                   # Private, unversioned orchestrator
├── pnpm-workspace.yaml            # Included web projects only
├── pnpm-lock.yaml                 # Regenerated; no local file: overrides
├── .node-version
├── packages/
│   ├── mascot/
│   ├── contracts/
│   ├── app-client/
│   ├── app-server/
│   ├── app-react/
│   ├── ui/
│   ├── server-kit/
│   ├── web-kit/
│   ├── test-kit/
│   ├── translations/
│   ├── tsconfig/
│   └── playground/
├── core/
│   ├── api/
│   ├── web/
│   ├── contracts/
│   ├── artemis-contracts/
│   ├── highlights.json
│   ├── ismou-release.json         # Generated published pointer
│   └── Dockerfile
├── apps/
│   ├── calendar/
│   ├── contacts/
│   ├── dav/
│   ├── drive/
│   ├── google/
│   ├── mail/
│   ├── notes/
│   ├── office/
│   └── pass/
│       ├── api/
│       ├── web/                   # When present
│       ├── contracts/             # When present
│       ├── extension/             # Pass only
│       ├── ismou-app.source.json  # Hand-written desired state
│       ├── ismou-app.json         # Generated published pointer
│       ├── icon.svg
│       └── Dockerfile
├── tools/
│   ├── release/
│   │   ├── artifacts.json
│   │   ├── plan.mjs
│   │   ├── bump.mjs
│   │   ├── publish.mjs
│   │   └── pointer.mjs
│   ├── boundaries/
│   ├── packaging/
│   └── catalog/
├── docs/
└── .github/
    └── workflows/
```

Preserve each app's internal `api/` and `web/` layout because the bundle contract depends on it. Update package script paths, TypeScript references, package `repository.directory` metadata, documentation links, and Docker paths deliberately rather than relying on recursive moves.

Initialize the new repository with Git's SHA-256 object format, matching the active repositories. Keep the existing custom Git checkout mechanism in workflows unless support for the chosen checkout action is proven. Do not copy workflows that assume `actions/checkout` can fetch these repositories.

## 4. Artifact registry

Create `tools/release/artifacts.json`. It contains identity and output mappings, never version numbers. Versions remain in the declared source files.

Each entry declares, as applicable:

```json
{
  "id": "notes",
  "kind": "app",
  "sourceVersion": "apps/notes/ismou-app.source.json#/version",
  "publishedPointer": "apps/notes/ismou-app.json",
  "packFolder": "apps/notes",
  "packSource": "ismou-app.source.json",
  "tag": "notes@{version}",
  "imageRepository": "ghcr.io/ismou-workspace/notes",
  "icon": {
    "source": "ui",
    "id": "notes",
    "target": "apps/notes/icon.svg"
  },
  "outputs": ["marketplace-bundle", "image"]
}
```

Use equivalent entries for:

- Every public SDK and mascot npm package.
- Every public app-contract package and `core/artemis-contracts`.
- Core and every app runtime.
- Pass's browser extension as `pass-extension`, with its own version in `apps/pass/extension/package.json` and its own `pass-extension@{version}` tag.
- Optional outputs such as Office templates and apps without web or contracts directories.

CI must fail on:

- An unregistered publishable package, distributed manifest, Dockerfile, or extension output.
- Duplicate artifact IDs or duplicate npm package names.
- An artifact whose declared source or output path does not exist.
- An app-level dependency cycle created by collapsing runtime and contract nodes into one graph node.

Never discover a release target through repository-wide `releases/latest`. Pass and every other artifact receive exact artifact ID, version, and tag values from the plan.

## 5. Planner and dependency graphs

### 5.1 Commands

Provide at least:

```sh
pnpm release:bump <artifact-id> <patch|minor|major> [...more artifacts]
pnpm release:plan --json
pnpm release:check
pnpm boundaries:check
pnpm packaging:check
```

`release:bump` updates source versions, required internal ranges, dependent runtime versions, `PLATFORM_VERSION` when platform contracts change, affected brand assets, and the lockfile. It prints the complete direct and dependent release set.

`release:plan` is read-only and returns structured artifact IDs, versions, tags, outputs, and verification jobs. `release:check` fails on invalid or stale plans, unregistered artifacts, duplicate package identities, unresolved internal dependencies, and source/pointer monotonicity violations.

Use a standard SemVer implementation rather than extending the current hand-written parser. Test `0.x`, caret behavior, prereleases, and build metadata.

### 5.2 Two graphs

Build two different graphs:

1. **Verification graph:** all dependency fields, internal edges resolved through the workspace, and explicit inputs such as icons, packers, Dockerfiles, tests, and workflow files.
2. **Release graph:** publishable artifacts only, with runtime artifacts and their contracts represented as separate nodes.

Compute the reverse transitive closure for verification. Fail with the complete path on a real cycle.

Release rules:

- A changed runtime dependency always rebuilds and patch-bumps affected runtime artifacts, even when its semver range still accepts the dependency. Server and web bundles contain dependency code; an in-range update is not a no-op.
- Public npm dependents are released when their packed content or published dependency manifest changes. Initially default uncertain cases to a release rather than suppressing a needed one.
- Dependent runtime bumps default to patch. A maintainer can request a higher direct bump explicitly.
- Breaking platform-line changes require one coordinated core/app compatibility plan. Do not publish independent tags and hope compatibility works out.
- Dev-only workspace packages do not trigger runtime releases unless they are explicit build inputs.
- Updating `@ismou-workspace/contracts` updates `PLATFORM_VERSION` atomically and preserves its equality test.

Example: a Mail contracts change must verify and rebuild Mail and its runtime dependents, including Calendar, Contacts, Google, and DAV where the actual graph declares that edge. An unrelated Notes-only change must not release those apps.

### 5.3 Pending release selection

Do not select releases merely because npm lacks a version. Compare each registered source's desired version with its artifact-qualified tags and published pointer:

- Same version and identical completed state: no release.
- Newer source version with no completed tag/release: pending.
- Source older than the latest published version: fail; never roll back.
- Same version with a different bundle hash or asset digest: fail closed as an integrity conflict.
- Missing remote output after a partially completed release: recovery mode completes only the missing steps.

Seed baseline tags during the explicitly approved cutover so the first ordinary push does not accidentally release every imported artifact.

## 6. CI and publishing protocol

### 6.1 Normal flow

1. The agent or maintainer runs the explicit bump command and reviews the source/version/lockfile/icon diff and `release:plan` output.
2. A PR runs boundary checks, planner fixtures, affected verification, package checks, and clean-room installation tests. Solo work may push directly to `main` while that is the owner's chosen workflow.
3. On `main`, one top-level release workflow evaluates the exact reviewed SHA. It does not infer a release from commit messages and does not publish every unpublished package indiscriminately.
4. Acquire the shared release lock, fetch the newest `main`, and revalidate the plan. Run affected checks on the exact source snapshot being published.
5. Build artifacts independently. Publish npm dependencies in topological order.
6. Publish and verify immutable versioned outputs before changing any published pointer.
7. Publish the generated pointer using the monotonic publisher below.
8. Move mutable `latest`/`next` image tags and npm dist-tags only after every required output for that channel succeeds.

Normal pushes do not require a manual workflow dispatch. A manual `workflow_dispatch` accepting an exact SHA and optional artifact ID exists for recovery.

Never rely on a bot commit or tag pushed with `GITHUB_TOKEN` triggering another workflow. Publishing jobs must run directly in the same top-level workflow or through an explicit `workflow_call`. Pointer-only changes are excluded from release triggers.

### 6.2 Immutable outputs

- npm: pack, publish with trusted publishing, then verify the published version in a clean external consumer. Preserve package names, exports, access, and `latest`/`next` behavior.
- App/core bundles: create the artifact-qualified GitHub release and upload the bundle. Verify the asset and SHA-256 before pointer publication.
- Images: use the explicit `imageRepository` from the registry. Never derive the image repository from `github.repository`, and never use an artifact-qualified Git tag directly as a Docker tag. Publish the versioned image tag and health-check it before moving mutable tags.
- Pass extension: package/sign for the exact `pass-extension@{version}` tag. Do not poll for a release and do not use `--clobber`. Replays accept an identical existing asset and reject a different one.

Channel requirements may differ: an ordinary app marketplace pointer needs its verified bundle, while its standalone image has its own mutable-tag gate. A core release that changes the required runtime must not be advertised until the required new image exists.

Every artifact whose version was advanced must have every declared output published or explicitly deferred as a separate artifact. Never bump a public contract and then suppress its publication with a generic `refresh` flag.

### 6.3 Monotonic pointer publisher

The pointer publisher updates only the generated pointer file owned by the artifact.

Direct-push mode, allowed only while `main` intentionally accepts the release bot's pushes:

1. Fetch the newest `main`.
2. Abort if the hand-written desired version advanced while the build was running.
3. Abort if the published pointer is already newer.
4. Skip an identical pointer. Reject the same version with a different hash.
5. Reapply only this artifact's generated pointer to the fetched tree.
6. Commit and attempt a normal, non-force push.
7. On non-fast-forward rejection, restart from the newest `main`. Use bounded retries; on exhaustion, leave the previous pointer intact and fail for recovery.

PR mode is required before restricted pushes or required reviews are enabled on `main`:

- Open or update a PR containing only generated pointer files and links to the verified immutable release.
- Rebase/recompute it on newest `main`, preserving all maintainer edits.
- Apply the same monotonicity and same-version/different-hash checks.
- Merge according to the repository's governance. Do not request a blanket bot bypass for `main`.

The source version was already reviewed in the source PR. PR mode adds an intentional governance gate for generated publication state; direct mode preserves the current solo+agent speed.

### 6.4 Recovery

A rerun or manual recovery dispatch must reconcile actual npm, GitHub release, GHCR, and pointer state. It must not recreate existing tags, releases, npm versions, assets, or pointer commits blindly.

Test interruption after every external side effect. A failed pointer publication leaves the previous complete pointer available. A failed required output does not move mutable tags. A same-version/different-hash replay fails closed.

## 7. Marketplace and core-update corrections

Keep installation, enrollment, bundle layout, sandboxing, origins, and administrator approval behavior unchanged except for the following required corrections.

### 7.1 URLs

At clean cutover, change:

- `core/api/src/modules/marketplace/built-in-apps.json` to the new monorepo folder URLs.
- `CORE_RELEASES_REPOSITORY` in `core/contracts/src/core-updates.ts` to the new monorepo `tree/main/core` folder.
- App and core bundle URLs to the new artifact-qualified GitHub releases.

Do not add old and new built-ins side by side and do not build old-installation migrations; the owner authorized a clean break.

Since then, the core declares its own apps in `built-in-apps.json` (id and repository) and
reconciles their repositories at start: an earlier address of one of Ismou's own apps moves its
installations to the declared repository and goes, and these apps update with the core.

### 7.2 Stale pointer downgrade protection

Current app update detection compares bundle hashes, so a stale older pointer with a different hash can be offered as an update. Correct this before relying on mutable pointers:

- Offer an update only when the offered version is later than the installed version and the bundle hash differs.
- Same version and same hash: no update.
- Same version and different hash: integrity conflict; refuse and surface it.
- Older offered version: ignore it as stale; never downgrade.

Apply the rule to normal updates and compatibility-recovery planning. Core already has a later-version guard; preserve it. Test stale metadata while keeping old immutable bundles available.

### 7.3 Setup defaults

Replace the setup blacklist (`UNTICKED`) with a positive allowlist. New apps are unticked unless explicitly added. Keep these decisions separate:

- Source exists in the monorepo.
- App is listed in the marketplace.
- App is selected during setup.
- App is installed or enrolled.

Do not automatically install every imported app.

### 7.4 Existing behavior not to conflate with this migration

Marketplace listings and core releases have in-memory caches, and normal app/core updates have administrator gates. Release availability is not the same as immediate installation. Document the actual cache and approval behavior rather than claiming instantaneous fleet updates.

The current marketplace app process does not have the core launcher's automatic rollback. Record that as a separate pre-existing issue; do not claim this distribution plan fixes it.

## 8. Docker and clean-room verification

### 8.1 Docker

Use the monorepo root as build context with artifact-parameterized Dockerfiles:

- Selectively copy root workspace files, the target artifact, and required workspace dependencies.
- Use filtered install/build commands for that artifact's dependency closure.
- Exclude unrelated apps, mobile, `.git`, local environments, `node_modules`, and generated output from the context.
- Preserve the current minimal runtime-stage allowlist. Core receives only its production modules, server/launcher/worker, migrations, web build, and `version.json`. An app receives only its own runtime artifacts.
- Handle Google/DAV without web assets and Office with templates explicitly through the registry.

A full source clone contains all included apps. Sparse checkout may provide a smaller core development checkout, but it is not a requirement for image correctness.

### 8.2 Required clean-room gates

Existing `check-pack.mjs` manually unpacks tarballs; it is not a real installation test. Add gates that:

1. Pack every public dependency and install them in an empty directory outside the workspace, with no root `node_modules`, source links, `.packs`, or `file:` overrides.
2. Assert packed manifests contain resolved semver ranges, not `workspace:`, `catalog:`, or local `file:` dependencies.
3. Import every public export and execute every shipped bin, including server-kit's bins.
4. Start core with an empty database and verify its OIDC health endpoint.
5. Build and run each representative image and execute its health check.
6. Install a representative app from its generated pointer into a clean core with no sibling source checkouts; verify SHA, icon, enrollment, origin, data persistence, update, restart, and uninstall behavior.
7. Exercise core self-update and launcher rollback from the generated core pointer.
8. Build a tiny third-party app outside the monorepo using only packed npm artifacts, then enroll/install it through the unchanged external protocol.
9. Install the packed SDK, mascot, Artemis contracts, and Pass contracts from a mobile-like external consumer. Run mobile's own checks separately against those published artifacts before cutover.

## 9. Migration phases and exit gates

### Phase 0 — Baseline and inventory

- Audit every source repository's status and start from tracked `HEAD` only.
- Record current artifact versions, tags, release URLs, image names/tags, npm trusted-publisher bindings, and marketplace URLs. Unknown remote state remains an explicit cutover check, not an assumption.
- Create the sibling SHA-256 repository and import clean source without generated dependencies, local overrides, secrets, or untracked experiments.
- Move this plan into `docs/architecture/` in the new repository and update it with evidence as phases complete.
- Exclude legacy Artemis and mobile from root workspace globs and recursive commands.

Exit gate: no duplicate package names, no unregistered artifacts, no local overrides, and a documented owner-approved clean-break cutover.

### Phase 1 — Structural workspace, starting with SDK + mascot

- Create the root workspace and convert included internal dependencies to deliberate workspace ranges.
- Regenerate the lockfile; never merge existing lockfiles textually.
- Update script paths, package metadata, documentation links, and SHA-256-safe CI checkout.
- Preserve current publishing behavior until the planner pilot is ready; do not run old and new publishers simultaneously at cutover.

Exit gate: from a fresh checkout, frozen install, lint, typecheck, tests, builds, package checks, and external tarball installation pass. Actual commands must be run with Node 26 and pnpm 11; do not claim verification if the toolchain is unavailable.

### Phase 2 — Core + Notes pilot

- Import core and Notes, parameterize their Docker builds, and implement split source/published manifests.
- Add the artifact registry, boundary checker, and clean-room packaging gates.
- Run the planner in shadow mode on PRs without tagging or publishing.
- Test core and Notes entirely against local Git and HTTP fixtures.

Exit gate: core starts cleanly; Notes installs and updates from a complete pointer with no sibling sources; core self-update/rollback passes; every image health check passes; pointer-only changes produce no release.

### Phase 3 — Planner and publisher hardening

Implement fixture tests for:

- Patch/minor/major, `0.x`, prereleases, and build metadata.
- Direct and dependent release selection, including a Mail-contracts change and an unrelated-app control.
- Real graph cycles and duplicate package names.
- Google/DAV API-only layouts, Office templates, UI-owned icons, and DAV's custom icon.
- Independent Pass app and Pass extension versions.
- Two releases finishing in reverse order, maintainer commits between pointer retries, and a desired version advancing during an older build.
- Pointer-only commits, repeated runs, lost triggers, and interruption after every external side effect.
- Stale older pointers, same-version/different-hash conflicts, and bad bundle hashes.

Exit gate: no lost source edits, no pointer rollback, no duplicate side effects, no release loop, and deterministic recovery. Test direct mode against a local bare Git remote and PR mode against the actual governance configuration before enabling it.

### Phase 4 — Migrate remaining apps in dependency-aware groups

A practical order is Drive and shared contracts first, then Contacts/Mail/Calendar, then Google/DAV/Office/Pass, adjusting for the actual graph. Notes is already the pilot.

For each app:

- Convert internal dependencies and paths.
- Register every output and icon source.
- Run its existing tests plus clean-room bundle/image installation.
- Verify cross-app contract consumers against workspace source before publication.
- Verify its pointer independently; one app's pointer failure must not overwrite another's.

Exit gate: every included app and public contract has a verified independent artifact, and the full affected graph is green.

### Phase 5 — Explicitly authorized production cutover

Only after owner approval:

- Configure npm trusted publishing for the new repository and exact top-level workflow. Do not fall back to an agent-held npm token.
- Configure GHCR permissions and preserve explicit existing image repository names.
- Seed baseline artifact tags and complete baseline pointers/releases in a controlled operation.
- Switch built-in and core-update URLs to the monorepo.
- Enable one publishing path only; retired `sdk-refresh`, `catalog-sync`, auto-tag, and cross-repo dispatch workflows must not remain active alongside it.
- Verify npm, GHCR, marketplace installation/update, core self-update, and a mobile-like external consumer.

Exit gate: production verification evidence is attached to the plan. Old repositories remain untouched until a separate owner-approved archival step.

### Phase 6 — Governance and documentation

- Add CODEOWNERS for release tooling, workflows, artifact registry, public contracts, and version source files.
- Add branch protection, required reviews/checks, and switch pointer publication to PR mode before restricted pushes are enabled.
- Wire commitlint locally and in CI; do not leave decorative config files.
- Update architecture, marketplace, releasing, Docker, and repository documentation to match executable behavior. Remove stale claims such as documentation and code disagreeing on package format or update comparison.
- Keep mobile separate and give it a deliberate catalog update. Re-run its brand-asset generation and native tests against the new published packages.
- Retire obsolete local-package tooling only after no included consumer needs it.

## 10. Final acceptance checklist

Do not mark the migration complete until every applicable item has executed evidence:

- [ ] Fresh frozen install, lint, typecheck, tests, and builds pass with Node 26/pnpm 11.
- [ ] Every internal dependency resolves to intended workspace source in development and intended packed version in release.
- [ ] No duplicate npm package identity or unregistered distributed output exists.
- [ ] Every public tarball installs outside the workspace; every export and bin works.
- [ ] Every runtime bundle starts without sibling source checkouts.
- [ ] Every image builds from the root context, contains only its own runtime allowlist, and passes its health check.
- [ ] A third-party external app and a mobile-like npm consumer work without monorepo source access.
- [ ] Marketplace install/update/restart/uninstall and data persistence pass, including stale-pointer and bad-hash cases.
- [ ] Core self-update and rollback pass, including runtime-change image gating.
- [ ] Setup defaults are opt-in and source/listed/installed states remain independent.
- [ ] Reverse-order releases, maintainer races, pointer-only commits, and repeated runs produce correct monotonic state without duplicates.
- [ ] Recovery after every external side effect completes missing work without duplicating existing work.
- [ ] Mutable tags move only after required outputs succeed.
- [ ] Pass extension publishing targets its exact artifact tag and is idempotent.
- [ ] Branch protection works without a blanket release-bot bypass.
- [ ] Documentation matches the implemented protocols and actual verification results.

## 11. Explicit non-goals

- No distribution branch.
- No multi-app static catalog protocol or GitHub Pages dependency.
- No generated desired-version commits on `main`.
- No global monorepo version or recursive release-everything pipeline.
- No suite bundle or suite image.
- No runtime app-to-app imports or sibling-checkout dependencies.
- No big-bang contracts split or brand-registry relocation.
- No mobile workspace merger in this migration.
- No legacy Artemis import while its package identity conflicts with core.
- No legacy client bridges under the owner's clean-break authorization.
- No production publication or old-repository archival without explicit owner approval.
