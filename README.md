# Ismou monorepo

One source repository for Ismou's active web platform: the SDK packages, mascot, the core,
and every app (Calendar, Contacts, DAV, Drive, Google, Mail, Notes, Office, Pass), each
released as an independently versioned artifact.

## Layout

- `packages/` — the SDK packages (`contracts`, `app-server`, `app-react`, `app-client`,
  `ui`, `server-kit`, `web-kit`, `test-kit`, `translations`, `tsconfig`), `mascot`, and the
  SDK `playground`.
- `core/` — the core platform: `api/`, `web/`, `contracts/`, `artemis-contracts/`, its
  hand-written version (`package.json`), release highlights (`highlights.json`), and the
  generated published pointer (`ismou-release.json`).
- `apps/<id>/` — each app: `api/`, `web/` (when present), `contracts/` (when present),
  `extension/` (Pass only), the hand-written desired manifest (`ismou-app.source.json`),
  the generated published pointer (`ismou-app.json`), `icon.svg`, and its `Dockerfile`.
- `tools/release/` — the artifact registry (`artifacts.json`) and the release planner,
  bumper, and pointer publisher.
- `tools/boundaries/`, `tools/packaging/` — dependency-boundary and registry checks.
- `docs/architecture/` — the implementation plan and the releasing documentation.

Excluded, deliberately: `mobile` (its own workspace and repository, consumes the published
npm artifacts) and legacy `artemis` (historical; its contracts package name conflicts with
`core/artemis-contracts`).

## Requirements

Node 26 and pnpm 11 (see `.node-version`).

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm test
```

## Common commands

```sh
pnpm lint              # biome check (root biome.json)
pnpm typecheck         # recursive
pnpm release:plan      # read-only release plan
pnpm release:check     # validate registry, graph, versions, pointers
pnpm boundaries:check  # cross-app dependencies go through public contracts only
pnpm packaging:check   # registry consistency
```

Releasing, versioning, and pointer publication are documented in
[docs/architecture/releasing.md](docs/architecture/releasing.md); the normative migration
plan is [docs/architecture/MONOREPO_IMPLEMENTATION_PLAN.md](docs/architecture/MONOREPO_IMPLEMENTATION_PLAN.md).
