import { eq, lte } from 'drizzle-orm';
import type { DavDatabase } from '../../database/dav-database';
import { davConnections } from '../connections/dav-connection.entity';
import { davTrash } from './dav-trash.entity';

/** What the bridge moved to its own trash folder, and from where. */
export function createDavTrashRepository(database: DavDatabase) {
  return {
    list(connectionId: string) {
      return database.select().from(davTrash).where(eq(davTrash.connectionId, connectionId)).all();
    },

    find(refId: string) {
      return database.select().from(davTrash).where(eq(davTrash.refId, refId)).get();
    },

    add(row: typeof davTrash.$inferInsert) {
      database
        .insert(davTrash)
        .values(row)
        .onConflictDoUpdate({ target: davTrash.refId, set: row })
        .run();
    },

    remove(refId: string) {
      database.delete(davTrash).where(eq(davTrash.refId, refId)).run();
    },

    /** Those trashed before `before`, with whose connection they are. */
    older(before: Date) {
      return database
        .select({
          refId: davTrash.refId,
          connectionId: davTrash.connectionId,
          accountId: davConnections.accountId,
        })
        .from(davTrash)
        .innerJoin(davConnections, eq(davConnections.id, davTrash.connectionId))
        .where(lte(davTrash.trashedAt, before))
        .all();
    },
  };
}

export type DavTrashRepository = ReturnType<typeof createDavTrashRepository>;
