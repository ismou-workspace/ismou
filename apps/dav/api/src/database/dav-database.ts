import { type Database, openDatabase } from '@ismou-workspace/server-kit';
import type { DavConfig } from '../dav.config';
import * as schema from './schema';

export type DavDatabase = Database<typeof schema>;

/** Opens the bridge's database and applies pending migrations. */
export function openDavDatabase(config: Pick<DavConfig, 'databasePath' | 'migrationsFolder'>) {
  return openDatabase({
    path: config.databasePath,
    schema,
    migrationsFolder: config.migrationsFolder,
  });
}
