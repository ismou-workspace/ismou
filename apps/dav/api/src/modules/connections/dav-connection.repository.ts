import type { SecretBox } from '@ismou-workspace/server-kit';
import { and, asc, eq } from 'drizzle-orm';
import type { DavDatabase } from '../../database/dav-database';
import { davAllowedHosts } from './dav-allowed-host.entity';
import { davConnections } from './dav-connection.entity';

export type DavConnectionRow = typeof davConnections.$inferSelect;
/** A connection with its password opened. */
export type DavConnection = DavConnectionRow;

type Changes = Partial<Omit<DavConnectionRow, 'id' | 'accountId'>>;

/** The connections, their passwords sealed in the database and opened as they are read. */
export function createDavConnectionRepository(database: DavDatabase, secrets: SecretBox) {
  /** None when the bridge's key can't open its password. */
  const open = (row: DavConnectionRow): DavConnection[] => {
    const password = secrets.open(row.password);
    return password === undefined ? [] : [{ ...row, password }];
  };
  const sealed = <Values extends Changes>(values: Values): Values => ({
    ...values,
    ...(values.password !== undefined && { password: secrets.seal(values.password) }),
  });
  const mine = (accountId: string, id: string) =>
    and(eq(davConnections.accountId, accountId), eq(davConnections.id, id));

  return {
    list(accountId: string): DavConnection[] {
      return database
        .select()
        .from(davConnections)
        .where(eq(davConnections.accountId, accountId))
        .orderBy(asc(davConnections.connectedAt), asc(davConnections.id))
        .all()
        .flatMap(open);
    },

    find(accountId: string, id: string): DavConnection | undefined {
      const row = database.select().from(davConnections).where(mine(accountId, id)).get();
      return row && open(row)[0];
    },

    insert(connection: DavConnectionRow): void {
      database.insert(davConnections).values(sealed(connection)).run();
    },

    update(accountId: string, id: string, changes: Changes): void {
      database.update(davConnections).set(sealed(changes)).where(mine(accountId, id)).run();
    },

    /** Its refs and trash rows go with it (foreign keys). */
    delete(accountId: string, id: string): void {
      database.delete(davConnections).where(mine(accountId, id)).run();
    },

    deleteAccount(accountId: string): void {
      database.delete(davConnections).where(eq(davConnections.accountId, accountId)).run();
    },

    allowedHosts(): string[] {
      return database
        .select({ host: davAllowedHosts.host })
        .from(davAllowedHosts)
        .orderBy(asc(davAllowedHosts.host))
        .all()
        .map(({ host }) => host);
    },

    setAllowedHosts(hosts: readonly string[], updatedBy: string): void {
      database.transaction((transaction) => {
        transaction.delete(davAllowedHosts).run();
        const updatedAt = new Date();
        for (const host of new Set(hosts)) {
          transaction.insert(davAllowedHosts).values({ host, updatedBy, updatedAt }).run();
        }
      });
    },
  };
}

export type DavConnectionRepository = ReturnType<typeof createDavConnectionRepository>;
