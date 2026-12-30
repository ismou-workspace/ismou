import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { davConnections } from '../connections/dav-connection.entity';

/** What the bridge moved to `.ismou-trash` on a server that has no trash of its own. */
export const davTrash = sqliteTable('dav_trash', {
  refId: text().primaryKey(),
  connectionId: text()
    .notNull()
    .references(() => davConnections.id, { onDelete: 'cascade' }),
  originalHref: text().notNull(),
  trashedAt: integer({ mode: 'timestamp_ms' }).notNull(),
});
