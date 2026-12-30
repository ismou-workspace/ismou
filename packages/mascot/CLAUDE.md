# Ismou mascot

`@ismou-workspace/mascot`: Artemis, as a picture, her outline, her eyes and their moves, framework-free. The SDK's `ui` and the mobile apps draw her.

- `src/`: the package (`src/mascot.ts` is its entry point); `assets/`: her picture, 900 px; `scripts/write-body.ts` (`pnpm body`) writes `src/body.ts` and the PNG from the webp; `test/`: its tests; `playground/`: `pnpm dev`, to look at her
- Her body never changes shape: only her eyes move. Nothing here needs a DOM
- Its own repository, not the SDK's: SHA-1 (the SDK and the apps are SHA-256), so its workflows use `actions/checkout`
- Documentation of the platform is the SDK's: https://github.com/ismou-workspace/sdk/tree/main/docs. Releasing: [releasing](https://github.com/ismou-workspace/sdk/blob/main/docs/conventions/releasing.md)

## Toolchain

Node 26 LTS (`.node-version`), pnpm 11. On this Windows machine, in Git Bash, `source ../scripts/env.sh` (the workspace folder's) puts Node 26 first.

## Commands

- `pnpm install` / `pnpm typecheck` / `pnpm test` / `pnpm lint` / `pnpm format` / `pnpm build`
- `node scripts/check-pack.mjs --import`: packs it as the release does, installs the tarball in a throwaway folder and imports it from Node, the way a consumer does (CI and the release run it)

## Releasing

Raise `version` in `package.json` and push `main`: the release workflow checks, builds, publishes (npm trusted publishing) when npm doesn't have the version, and tags it `mascot@<version>`. A published version can't be fixed, only replaced: before pushing, run the checks above, and for a change to how it draws, try the packed tarball in the SDK (`pnpm pack` here, `pnpm add <tarball>` there, undone after) and run its tests. Then bump the consumers' catalogs: the SDK's (`@ismou-workspace/mascot` is pinned exactly) and the mobile repository's, with `scripts/bump-catalog.sh mascot <version>` in the workspace folder.

## Good to know

- Biome also formats Markdown: run `pnpm format` before `pnpm lint`, docs included.
- Commits are authored as the repository's local `user.email`; never the global one.
