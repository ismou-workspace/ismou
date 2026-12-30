import { defineConfig } from 'vitest/config';

// The vault key tests derive keys with argon2 on purpose (a KDF is slow): they need
// more than vitest's default 5 s timeout, as the sibling packages' configs provide.
export default defineConfig({
  test: {
    testTimeout: 20_000,
  },
});
