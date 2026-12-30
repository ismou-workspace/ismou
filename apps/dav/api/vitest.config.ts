import { defineConfig } from 'vitest/config';

// Some tests read thousands of objects from the fake server: slow on a busy machine.
export default defineConfig({ test: { testTimeout: 30_000 } });
