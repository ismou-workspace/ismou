import { index, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { davConnections } from '../connections/dav-connection.entity';

export const REF_KINDS = ['address-book', 'contact', 'calendar', 'event', 'file'] as const;
export type RefKind = (typeof REF_KINDS)[number];

/**
 * Addresses, never contents: an address is too long for an entity's id and changes when a file
 * is renamed, while shares need an id that lasts. An entity's id is a ref's.
 */
export const davRefs = sqliteTable(
  'dav_refs',
  {
    id: text().primaryKey(),
    connectionId: text()
      .notNull()
      .references(() => davConnections.id, { onDelete: 'cascade' }),
    kind: text().$type<RefKind>().notNull(),
    href: text().notNull(),
    /** Nextcloud's `oc:fileid`, an object's `UID`. */
    serverId: text(),
  },
  (table) => [
    uniqueIndex('dav_refs_href_index').on(table.connectionId, table.href),
    index('dav_refs_server_index').on(table.connectionId, table.serverId),
  ],
);
