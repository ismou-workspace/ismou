import { defineConfig } from 'vitest/config';

// Its own config: the playground's vite.config.ts sets the playground as the root.
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
  },
});
