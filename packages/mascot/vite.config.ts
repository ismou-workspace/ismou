import { defineConfig } from 'vite';

// The local render playground: `pnpm dev`, then http://localhost:5190.
export default defineConfig({
  root: 'playground',
  server: { port: 5190 },
});
