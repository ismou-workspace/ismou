import { randomInt } from 'node:crypto';
import { and, eq, inArray, like } from 'drizzle-orm';
import type { DavDatabase } from '../../database/dav-database';
import { davRefs, type RefKind } from './dav-ref.entity';

export type DavRef = typeof davRefs.$inferSelect;

const ID_ALPHABET = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const ID_LENGTH = 16;
/** SQLite's limit of parameters is far higher. */
const CHUNK = 500;

const newId = () =>
  Array.from({ length: ID_LENGTH }, () => ID_ALPHABET[randomInt(ID_ALPHABET.length)]).join('');

const chunksOf = <Item>(items: readonly Item[]) =>
  Array.from({ length: Math.ceil(items.length / CHUNK) }, (_, index) =>
    items.slice(index * CHUNK, (index + 1) * CHUNK),
  );

export interface NewRef {
  kind: RefKind;
  href: string;
  serverId?: string | null;
}

export function createDavRefRepository(database: DavDatabase) {
  /** `LIKE` finds by the prefix, its wildcards then told apart. */
  const under = (connectionId: string, href: string) =>
    database
      .select()
      .from(davRefs)
      .where(and(eq(davRefs.connectionId, connectionId), like(davRefs.href, `${href}%`)))
      .all()
      .filter((ref) => ref.href.startsWith(href));

  return {
    /** The ids of these addresses, in order: those unknown get one. */
    ensure(connectionId: string, wanted: readonly NewRef[]): DavRef[] {
      return database.transaction((transaction) => {
        const known = new Map<string, DavRef>();
        for (const chunk of chunksOf(wanted)) {
          const rows = transaction
            .select()
            .from(davRefs)
            .where(
              and(
                eq(davRefs.connectionId, connectionId),
                inArray(
                  davRefs.href,
                  chunk.map(({ href }) => href),
                ),
              ),
            )
            .all();
          for (const row of rows) known.set(row.href, row);
        }
        return wanted.map(({ kind, href, serverId = null }) => {
          const found = known.get(href);
          if (found) {
            if (serverId !== null && found.serverId !== serverId) {
              transaction.update(davRefs).set({ serverId }).where(eq(davRefs.id, found.id)).run();
              found.serverId = serverId;
            }
            return found;
          }
          const ref = { id: newId(), connectionId, kind, href, serverId };
          transaction.insert(davRefs).values(ref).run();
          known.set(href, ref);
          return ref;
        });
      });
    },

    find(id: string): DavRef | undefined {
      return database.select().from(davRefs).where(eq(davRefs.id, id)).get();
    },

    findByHref(connectionId: string, href: string): DavRef | undefined {
      return database
        .select()
        .from(davRefs)
        .where(and(eq(davRefs.connectionId, connectionId), eq(davRefs.href, href)))
        .get();
    },

    findByServerId(connectionId: string, serverId: string): DavRef | undefined {
      return database
        .select()
        .from(davRefs)
        .where(and(eq(davRefs.connectionId, connectionId), eq(davRefs.serverId, serverId)))
        .get();
    },

    /** Its address changed: it keeps its id. A folder's (ending in `/`) takes all below it. */
    move(connectionId: string, from: string, to: string): void {
      database.transaction((transaction) => {
        const moved = from.endsWith('/')
          ? under(connectionId, from)
          : [this.findByHref(connectionId, from)].filter((ref) => ref !== undefined);
        for (const ref of moved) {
          const href = to + ref.href.slice(from.length);
          // What was known at the new address is gone: something else is there now.
          transaction
            .delete(davRefs)
            .where(and(eq(davRefs.connectionId, connectionId), eq(davRefs.href, href)))
            .run();
          transaction.update(davRefs).set({ href }).where(eq(davRefs.id, ref.id)).run();
        }
      });
    },

    /** Forgets an address, and everything below it for a folder's. */
    remove(connectionId: string, href: string): void {
      const gone = href.endsWith('/')
        ? under(connectionId, href)
        : [this.findByHref(connectionId, href)].filter((ref) => ref !== undefined);
      for (const chunk of chunksOf(gone.map(({ id }) => id))) {
        database.delete(davRefs).where(inArray(davRefs.id, chunk)).run();
      }
    },
  };
}

export type DavRefRepository = ReturnType<typeof createDavRefRepository>;
