import { resolve } from 'node:path';
import {
  appUrlVariable,
  originVariable,
  parseEnvironment,
  portVariable,
  secretKeyVariable,
} from '@ismou-workspace/server-kit';
import { z } from 'zod';

// Defaults are relative to this module, which resolves identically from `src/` and bundled `dist/`.
const DavEnvironmentSchema = z.object({
  PORT: portVariable(4950),
  /** Public URL of the app, as enrolled by the core. */
  PUBLIC_URL: appUrlVariable(),
  /** Origin of the core this app trusts. */
  CORE_URL: originVariable(),
  /** Where this server reaches the core directly (the core runs it, on the loopback interface). */
  CORE_INTERNAL_URL: originVariable().optional(),
  DATABASE_PATH: z.string().min(1).default('./data/dav.db'),
  /** The key sealing the servers' passwords; by default, a file beside the database. */
  SECRET_KEY: secretKeyVariable(),
  MIGRATIONS_FOLDER: z
    .string()
    .min(1)
    .default(resolve(import.meta.dirname, '../drizzle')),
});

export function loadDavConfig(environment = process.env) {
  const variables = parseEnvironment(DavEnvironmentSchema, environment);
  return {
    port: variables.PORT,
    publicUrl: variables.PUBLIC_URL,
    coreUrl: variables.CORE_URL,
    coreInternalUrl: variables.CORE_INTERNAL_URL,
    databasePath: variables.DATABASE_PATH,
    secretKey: variables.SECRET_KEY,
    migrationsFolder: variables.MIGRATIONS_FOLDER,
  };
}

export type DavConfig = ReturnType<typeof loadDavConfig>;
