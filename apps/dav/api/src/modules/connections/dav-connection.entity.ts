import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import type { DavService, ServerKind } from './server-kinds';

/** One account linked to one server. Nothing the server holds is kept. */
export const davConnections = sqliteTable(
  'dav_connections',
  {
    /** The place's id: 10 characters, `a-z0-9`. */
    id: text().primaryKey(),
    accountId: text().notNull(),
    kind: text().$type<ServerKind>().notNull(),
    /** As the apps show it. */
    name: text().notNull(),
    username: text().notNull(),
    /** Sealed (`SecretBox`): never in the clear, never sent back. */
    password: text().notNull(),
    writable: integer({ mode: 'boolean' }).notNull(),
    disabledServices: text({ mode: 'json' }).$type<DavService[]>().notNull().default([]),
    /** The homes found at connection; `null`: the server offers no such service. */
    contactsUrl: text(),
    calendarsUrl: text(),
    filesUrl: text(),
    principalUrl: text(),
    /** The server emails guests itself. */
    autoSchedule: integer({ mode: 'boolean' }).notNull(),
    /** The server's own zone, when it tells one. */
    timeZone: text(),
    connectedAt: integer({ mode: 'timestamp_ms' }).notNull(),
    /** When it last answered or refused. */
    checkedAt: integer({ mode: 'timestamp_ms' }).notNull(),
    /** `refused`: it answered `401`; asked again only after ten minutes. */
    problem: text().$type<'refused'>(),
  },
  (table) => [
    index('dav_connections_account_index').on(table.accountId),
    uniqueIndex('dav_connections_server_index').on(
      table.accountId,
      table.kind,
      table.username,
      table.principalUrl,
    ),
  ],
);
