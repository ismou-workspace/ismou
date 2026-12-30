import type { ProviderCall, TypeProvider } from '@ismou-workspace/app-server';
import type { ProviderPlace } from '@ismou-workspace/contracts';
import { HTTPException } from 'hono/http-exception';
import type { DavConnection } from './dav-connection.repository';
import { type DavConnectionService, homeOf, servicesOf } from './dav-connection.service';
import { DavFailure, failureResponse, notFound } from './dav-errors';
import { type DavService, serverIconPath } from './server-kinds';

/*
 * Each connection is a source of its own for the apps: a "place" of the provider. Lists gather
 * them all, one that doesn't answer leaving its own out.
 */

export const readOnly = (server: string) =>
  new HTTPException(403, { message: `${server} is read-only.` });

const turnedOff = (server: string) =>
  new HTTPException(409, { message: `Turned off in the settings of ${server}.` });

/** A server's failure, as the platform hears of it; other errors as they are. */
export const answering = async <Value>(
  connection: DavConnection,
  work: () => Promise<Value>,
): Promise<Value> => {
  try {
    return await work();
  } catch (error) {
    throw failureResponse(error, connection.name);
  }
};

export function createDavSources(
  connections: DavConnectionService,
  service: DavService,
  type: string,
) {
  /** By call: which places didn't answer its list. */
  const listed = new WeakMap<ProviderCall, Promise<ReadonlySet<string>>>();

  const of = (ownerId: string) =>
    connections.list(ownerId).filter((connection) => servicesOf(connection).includes(service));

  return {
    of,

    /** The connection asked for, with the service on; `home` its root for the service. */
    connection(ownerId: string, connectionId: string): DavConnection & { home: string } {
      const found = connections.find(ownerId, connectionId);
      if (!found) throw notFound();
      const home = homeOf(found, service);
      if (home === null) throw notFound();
      // Never a 404 for what is turned off: the core would drop its shares.
      if (found.disabledServices.includes(service)) throw turnedOff(found.name);
      return { ...found, home };
    },

    assertWritable(connection: DavConnection): void {
      if (!connection.writable) throw readOnly(connection.name);
    },

    /** Where something new goes: the place asked, else the first that takes writes. */
    placeFor(call: ProviderCall): DavConnection & { home: string } {
      const found =
        call.place !== undefined
          ? of(call.ownerId).find(({ id }) => id === call.place)
          : of(call.ownerId).find(({ writable }) => writable);
      if (!found) {
        throw new HTTPException(409, { message: 'Connect a server that can be changed first.' });
      }
      this.assertWritable(found);
      return { ...found, home: homeOf(found, service) as string };
    },

    /** The `active` and `writable` of the provider. */
    active: (call: ProviderCall) => of(call.ownerId).length > 0,
    writable: (call: ProviderCall) => of(call.ownerId).some(({ writable }) => writable),

    /**
     * What each connection holds, in one list. A server that doesn't answer (or whose password
     * is refused) adds nothing, and its place says so.
     */
    async gather<Value>(
      call: ProviderCall,
      work: (connection: DavConnection & { home: string }) => Promise<Value[]>,
    ): Promise<Value[]> {
      const unavailable = new Set<string>();
      const all = Promise.all(
        of(call.ownerId).map(async (connection) => {
          try {
            return await work({ ...connection, home: homeOf(connection, service) as string });
          } catch (error) {
            // Anything a server can cause; a bug of the bridge still fails.
            if (!(error instanceof DavFailure || error instanceof HTTPException)) throw error;
            unavailable.add(connection.id);
            return [];
          }
        }),
      );
      listed.set(
        call,
        all.then(() => unavailable),
      );
      return (await all).flat();
    },

    /** The provider's `places`: after `gather`, which the platform runs first. */
    async places(call: ProviderCall): Promise<ProviderPlace[]> {
      const unavailable = (await listed.get(call)) ?? new Set<string>();
      return of(call.ownerId).map((connection) => ({
        id: connection.id,
        name: connection.name,
        icon: serverIconPath(connection.kind),
        writable: connection.writable,
        available: !unavailable.has(connection.id) && !connections.isRefused(connection),
      }));
    },

    type,
  };
}

export type DavSources = ReturnType<typeof createDavSources>;
export type Places = Pick<TypeProvider, 'active' | 'writable' | 'places'>;
