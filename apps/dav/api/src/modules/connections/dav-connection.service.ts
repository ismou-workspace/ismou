import { randomInt } from 'node:crypto';
import type { CoreChangesClient } from '@ismou-workspace/app-server';
import { CALENDAR_TYPE_ID, EVENT_TYPE_ID } from '@ismou-workspace/calendar-contracts';
import { CONTACT_TYPE_ID } from '@ismou-workspace/contacts-contracts';
import { DRIVE_ITEM_TYPE_ID } from '@ismou-workspace/drive-contracts';
import { HTTPException } from 'hono/http-exception';
import { createDavClient, type DavClient } from './dav.client';
import type { DavConnection, DavConnectionRepository } from './dav-connection.repository';
import {
  cleanAddress,
  type DavDiscovery,
  permittedBy,
  type ServerAccount,
} from './dav-discovery.service';
import { refused } from './dav-errors';
import { DAV_SERVICES, type DavService, SERVER_KIND_NAMES } from './server-kinds';

export const MAX_CONNECTIONS = 10;
/** A refused password isn't tried again before: servers lock accounts after repeated failures. */
const REFUSED_PAUSE_MS = 10 * 60 * 1000;
/** How long a failure to reach a server says it isn't responding, unless it answered since. */
const NOT_RESPONDING_MS = 5 * 60 * 1000;
const ID_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
const ID_LENGTH = 10;
/** A place's name fits in the apps' lists. */
const MAX_NAME_LENGTH = 60;

export const SERVICE_TYPES: Readonly<Record<DavService, readonly string[]>> = {
  contacts: [CONTACT_TYPE_ID],
  calendar: [CALENDAR_TYPE_ID, EVENT_TYPE_ID],
  files: [DRIVE_ITEM_TYPE_ID],
};

export interface NewConnection extends ServerAccount {
  writable: boolean;
}

/** The home a connection has for a service; `null`: the server offered none. */
export const homeOf = (connection: DavConnection, service: DavService): string | null =>
  ({
    contacts: connection.contactsUrl,
    calendar: connection.calendarsUrl,
    files: connection.filesUrl,
  })[service];

/** The services the server offers and the account left on. */
export const servicesOf = (connection: DavConnection): DavService[] =>
  DAV_SERVICES.filter(
    (service) =>
      homeOf(connection, service) !== null && !connection.disabledServices.includes(service),
  );

export interface DavConnectionServiceOptions {
  connections: DavConnectionRepository;
  discovery: DavDiscovery;
  /** The guarded fetch of XML. */
  fetch: typeof fetch;
  /** The guarded fetch of files: two minutes a request, any size, streamed. */
  fileFetch: typeof fetch;
  changes: Pick<CoreChangesClient, 'entity'>;
}

const alreadyConnected = () =>
  new HTTPException(409, { message: 'This account is already connected.' });

/** The connections of each account, and how its server is reached. */
export function createDavConnectionService({
  connections,
  discovery,
  fetch,
  fileFetch,
  changes,
}: DavConnectionServiceOptions) {
  /** By connection: when its server was last reached, and last wasn't. */
  const health = new Map<string, { failed: number; succeeded: number }>();

  function noted(connectionId: string, outcome: 'failed' | 'succeeded') {
    const known = health.get(connectionId) ?? { failed: 0, succeeded: 0 };
    health.set(connectionId, { ...known, [outcome]: Date.now() });
  }

  /** The account's lists of `services` fill, empty or change. */
  function listsChanged(accountId: string, services: readonly DavService[] = DAV_SERVICES) {
    for (const service of services) {
      for (const type of SERVICE_TYPES[service]) {
        void changes.entity({
          type,
          ownerId: accountId,
          id: null,
          change: 'updated',
          parentId: null,
        });
      }
    }
  }

  function get(accountId: string, connectionId: string): DavConnection {
    const connection = connections.find(accountId, connectionId);
    if (!connection) throw new HTTPException(404, { message: 'Not found.' });
    return connection;
  }

  const isRefused = ({ problem, checkedAt }: DavConnection) =>
    problem === 'refused' && Date.now() - checkedAt.getTime() < REFUSED_PAUSE_MS;

  /** A name no other connection of the account has: "Nextcloud", "Nextcloud 2". */
  function nameFor({ kind, address }: ServerAccount, taken: readonly string[]): string {
    const base = (
      kind === 'other' ? (cleanAddress(address)?.hostname ?? 'Server') : SERVER_KIND_NAMES[kind]
    ).slice(0, MAX_NAME_LENGTH - 3);
    let name = base;
    for (let number = 2; taken.includes(name); number += 1) name = `${base} ${number}`;
    return name;
  }

  return {
    list: (accountId: string) => connections.list(accountId),
    find: (accountId: string, connectionId: string) => connections.find(accountId, connectionId),
    get,

    /** Signs in to find what the server offers, and keeps the connection. */
    async connect(accountId: string, asked: NewConnection): Promise<DavConnection> {
      const limit = () => {
        if (connections.list(accountId).length >= MAX_CONNECTIONS) {
          throw new HTTPException(409, {
            message: `An account connects ${MAX_CONNECTIONS} servers at most.`,
          });
        }
      };
      limit();
      const server = await discovery.discover(asked);
      // Another connect may have finished meanwhile.
      limit();
      const existing = connections.list(accountId);
      const { kind, username, password, writable } = asked;
      if (
        existing.some(
          (other) =>
            other.kind === kind &&
            other.username === username &&
            other.principalUrl === server.principalUrl &&
            other.filesUrl === server.filesUrl,
        )
      ) {
        throw alreadyConnected();
      }
      const now = new Date();
      const connection: DavConnection = {
        id: Array.from(
          { length: ID_LENGTH },
          () => ID_ALPHABET[randomInt(ID_ALPHABET.length)],
        ).join(''),
        accountId,
        kind,
        name: nameFor(
          asked,
          existing.map(({ name }) => name),
        ),
        username,
        password,
        writable,
        disabledServices: [],
        ...server,
        timeZone: null,
        connectedAt: now,
        checkedAt: now,
        problem: null,
      };
      connections.insert(connection);
      listsChanged(accountId);
      return connection;
    },

    /** A new password, taken only once the server accepts it. */
    async setPassword(accountId: string, connectionId: string, password: string) {
      const connection = get(accountId, connectionId);
      const { kind, username } = connection;
      const address = connection.filesUrl ?? connection.principalUrl ?? '';
      const client = createDavClient({
        fetch,
        username,
        password,
        permits: permittedBy(kind, address),
      });
      const [entry] = await client.propfind(
        connection.principalUrl ?? address,
        ['d:resourcetype'],
        '0',
      );
      if (!entry) throw new HTTPException(502, { message: 'The server isn’t responding.' });
      connections.update(accountId, connectionId, {
        password,
        problem: null,
        checkedAt: new Date(),
      });
      listsChanged(accountId);
    },

    rename(accountId: string, connectionId: string, name: string) {
      get(accountId, connectionId);
      connections.update(accountId, connectionId, { name: name.slice(0, MAX_NAME_LENGTH) });
      listsChanged(accountId);
    },

    setWritable(accountId: string, connectionId: string, writable: boolean) {
      get(accountId, connectionId);
      connections.update(accountId, connectionId, { writable });
      listsChanged(accountId);
    },

    setServiceEnabled(
      accountId: string,
      connectionId: string,
      service: DavService,
      enabled: boolean,
    ) {
      const { disabledServices } = get(accountId, connectionId);
      const others = disabledServices.filter((disabled) => disabled !== service);
      connections.update(accountId, connectionId, {
        disabledServices: enabled ? others : [...others, service],
      });
      listsChanged(accountId, [service]);
    },

    /** Forgets the server: nothing is deleted on it. */
    remove(accountId: string, connectionId: string) {
      get(accountId, connectionId);
      connections.delete(accountId, connectionId);
      health.delete(connectionId);
      listsChanged(accountId);
    },

    deleteAccount(accountId: string) {
      connections.deleteAccount(accountId);
    },

    /**
     * The connection's server, signed in: a 409 while its password is refused. What it answers is
     * remembered (the password, whether it responds).
     */
    client(connection: DavConnection, { files = false } = {}): DavClient {
      const through = files ? fileFetch : fetch;
      const { id, accountId, kind, username, password } = connection;
      const current = connections.find(accountId, id) ?? connection;
      if (isRefused(current)) throw refused(current.name);
      const address = connection.filesUrl ?? connection.principalUrl ?? '';
      return createDavClient({
        fetch: (async (input, init) => {
          try {
            const response = await through(input, init);
            noted(id, response.status >= 500 ? 'failed' : 'succeeded');
            return response;
          } catch (error) {
            noted(id, 'failed');
            throw error;
          }
        }) as typeof fetch,
        username,
        password,
        permits: permittedBy(kind, address),
        onAnswer: (status) => {
          const problem = status === 401 ? 'refused' : null;
          const known = connections.find(accountId, id)?.problem ?? null;
          if (problem !== null || known !== null) {
            connections.update(accountId, id, { problem, checkedAt: new Date() });
          }
        },
      });
    },

    /** Whether the server couldn't be reached lately, and not reached since. */
    isNotResponding(connectionId: string): boolean {
      const known = health.get(connectionId);
      return (
        known !== undefined &&
        known.failed > known.succeeded &&
        Date.now() - known.failed < NOT_RESPONDING_MS
      );
    },

    isRefused,
  };
}

export type DavConnectionService = ReturnType<typeof createDavConnectionService>;
