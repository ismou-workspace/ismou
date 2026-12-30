import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'jsdom',
    // A whole app renders in each test, and the key is derived with Argon2 once.
    // The monorepo CI runs every package's tests concurrently: under that load the
    // derivation takes far longer than on a dev machine.
    testTimeout: 60_000,
    setupFiles: ['./test/support/setup.ts'],
    // The platform packages: the design system imports its pictures (SVG files), which Vite
    // resolves and Node does not.
    server: { deps: { inline: [/@ismou-workspace\//] } },
  },
});
