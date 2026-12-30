import { defineConfig } from 'vitest/config';
import { WxtVitest } from 'wxt/testing/vitest-plugin';

export default defineConfig({
  plugins: [WxtVitest()],
  test: {
    environment: 'jsdom',
    // A whole app renders in each test: more than vitest's default 5 s on a busy
    // machine, as the sibling packages' configs provide.
    testTimeout: 30_000,
    server: { deps: { inline: [/@ismou-workspace\//] } },
  },
});
