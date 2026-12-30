import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

/** The hosts of the administrator's own network people may connect. */
export const davAllowedHosts = sqliteTable('dav_allowed_hosts', {
  host: text().primaryKey(),
  updatedBy: text().notNull(),
  updatedAt: integer({ mode: 'timestamp_ms' }).notNull(),
});
