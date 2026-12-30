import { createPlatform, type PlatformConfig } from '@ismou-workspace/app-server';
import { CALENDAR_TYPE_ID, EVENT_TYPE_ID } from '@ismou-workspace/calendar-contracts';
import { CONTACT_TYPE_ID } from '@ismou-workspace/contacts-contracts';
import { DRIVE_ITEM_TYPE_ID } from '@ismou-workspace/drive-contracts';
import {
  createApiApp,
  createGuardedFetch,
  type Logger,
  type SecretBox,
} from '@ismou-workspace/server-kit';
import type { DavDatabase } from './database/dav-database';
import type { DavConfig } from './dav.config';
import { davManifest } from './dav.manifest';
import { createDavHomeRoutes } from './dav-home.routes';
import { createCalendarGateway } from './modules/calendars/calendar.gateway';
import { createDavCalendarProviders } from './modules/calendars/dav-calendar.providers';
import { createDavConnectionRepository } from './modules/connections/dav-connection.repository';
import { createDavConnectionService } from './modules/connections/dav-connection.service';
import { createDavDiscovery } from './modules/connections/dav-discovery.service';
import { createDavSources } from './modules/connections/dav-sources';
import { createAddressBookGateway } from './modules/contacts/address-book.gateway';
import { createDavContactProviders } from './modules/contacts/dav-contact.providers';
import { createDavContactService } from './modules/contacts/dav-contact.service';
import { createDavEventProviders } from './modules/events/dav-event.providers';
import { createDavEventService } from './modules/events/dav-event.service';
import { createEventGateway } from './modules/events/event.gateway';
import { createDavFileProviders } from './modules/files/dav-file.providers';
import { createDavFileService } from './modules/files/dav-file.service';
import { createDavTrashRepository } from './modules/files/dav-trash.repository';
import { createFileGateway, nextcloudOf } from './modules/files/file.gateway';
import { createFolderTrash, createServerTrash } from './modules/files/trash-backends';
import { createTrashExpiry } from './modules/files/trash-expiry.job';
import { createServerIconRoutes } from './modules/icons/server-icon.routes';
import { DAV_ICON } from './modules/icons/server-icons';
import { createInvitationHandlers } from './modules/invitations/handlers';
import { createDavRefRepository } from './modules/refs/dav-ref.repository';
import { createDavAccountSettings } from './modules/settings/dav-account.settings';
import { createDavAdministrationSettings } from './modules/settings/dav-administration.settings';
import { createCollectionCache } from './modules/sync/collection-cache';
import { createCollectionWatch } from './modules/sync/collection-watch.job';

/** A file going either way takes longer than a question. */
const FILE_TIMEOUT_MS = 120_000;
/** Past this many changes in a collection, its app reads it all again. */
const CHANGES_APART = 20;

export interface DavAppOptions {
  database: DavDatabase;
  config: DavConfig;
  /** Seals the servers' passwords in the database (`loadSecretKey`). */
  secrets: SecretBox;
  /** Logs every request and platform failures. Without one (tests), nothing is logged. */
  logger?: Logger;
  /** Outbound HTTP to the core (tests). Defaults to the global `fetch`. */
  fetch?: typeof globalThis.fetch;
  /** Outbound HTTP to people's servers (tests). Guarded, by default. */
  serverFetch?: typeof globalThis.fetch;
}

/** What `@ismou-workspace/app-server` needs to know about the bridge. */
export function davPlatformConfig(
  config: DavConfig,
  fetch?: typeof globalThis.fetch,
): PlatformConfig {
  return {
    appUrl: config.publicUrl,
    coreUrl: config.coreUrl,
    coreInternalUrl: config.coreInternalUrl,
    manifest: davManifest,
    icon: DAV_ICON,
    fetch,
  };
}

/**
 * Composition root of the bridge to CalDAV, CardDAV and WebDAV servers: an app that keeps no
 * data of theirs, and provides each account's contacts, calendars, events and files.
 */
export function createDavApp({
  database,
  config,
  secrets,
  logger,
  fetch,
  serverFetch,
}: DavAppOptions) {
  const connections = createDavConnectionRepository(database, secrets);
  // People type these addresses: the bridge must not become a way into the server's network.
  const allowedHosts = () => new Set(connections.allowedHosts());
  const xmlFetch = serverFetch ?? createGuardedFetch({ allowedHosts });
  const fileFetch =
    serverFetch ??
    createGuardedFetch({
      allowedHosts,
      timeoutMs: FILE_TIMEOUT_MS,
      maxResponseBytes: Number.POSITIVE_INFINITY,
    });
  const discovery = createDavDiscovery({ fetch: xmlFetch });
  const connectionService = createDavConnectionService({
    connections,
    discovery,
    fetch: xmlFetch,
    fileFetch,
    // The platform comes below: it is reached once requests come in.
    changes: { entity: (input) => platform.changes.entity(input) },
  });
  const refs = createDavRefRepository(database);
  const cache = createCollectionCache();
  const watch = createCollectionWatch({ cache, logger });

  /** What changed on a server without the bridge: one report a thing, up to twenty. */
  function changedElsewhere(
    type: string,
    connection: { id: string; accountId: string },
    hrefs: readonly string[],
  ) {
    const ids =
      hrefs.length > CHANGES_APART
        ? [null]
        : hrefs.map((href) => refs.findByHref(connection.id, href)?.id ?? null);
    for (const id of new Set(ids)) {
      void platform.changes.entity({
        type,
        ownerId: connection.accountId,
        id,
        change: 'updated',
        parentId: null,
      });
    }
  }

  const contactSources = createDavSources(connectionService, 'contacts', CONTACT_TYPE_ID);
  const addressBooks = createAddressBookGateway({
    connections: connectionService,
    cache,
    watch,
    changedElsewhere: (connection, _book, hrefs) =>
      changedElsewhere(CONTACT_TYPE_ID, connection, hrefs),
  });
  const contacts = createDavContactService({
    sources: contactSources,
    refs,
    books: addressBooks,
  });
  const calendarSources = createDavSources(connectionService, 'calendar', CALENDAR_TYPE_ID);
  const eventSources = createDavSources(connectionService, 'calendar', EVENT_TYPE_ID);
  const calendars = createCalendarGateway({ connections: connectionService });
  const eventGateway = createEventGateway({
    connections: connectionService,
    cache,
    watch,
    changedElsewhere: (connection, hrefs) => changedElsewhere(EVENT_TYPE_ID, connection, hrefs),
  });
  const events = createDavEventService({
    sources: eventSources,
    calendars,
    refs,
    events: eventGateway,
  });
  const fileSources = createDavSources(connectionService, 'files', DRIVE_ITEM_TYPE_ID);
  const gateway = createFileGateway({ connections: connectionService });
  const trash = createDavTrashRepository(database);
  const serverTrash = createServerTrash({ gateway, refs, connections: connectionService });
  const folderTrash = createFolderTrash({ gateway, refs, trash });
  const files = createDavFileService({
    sources: fileSources,
    gateway,
    refs,
    trashOf: (connection) => (nextcloudOf(connection) ? serverTrash : folderTrash),
  });
  const trashExpiry = createTrashExpiry({ connections, trash, refs, folderTrash, logger });
  const platform = createPlatform({
    database,
    config: davPlatformConfig(config, fetch),
    logger,
    onAccountDeleted: (accountId) => connectionService.deleteAccount(accountId),
    handlers: createInvitationHandlers({
      withToken: (token, path) => platform.core.withToken(token, path),
      sources: eventSources,
      calendars,
      events: eventGateway,
      service: events,
      refs,
    }),
    settings: {
      account: createDavAccountSettings({
        connectionService,
        count: {
          contacts: async (connection) => {
            const home = connection.contactsUrl as string;
            const all = await addressBooks.books({ ...connection, home });
            const cards = await Promise.all(
              all.map((book) => addressBooks.cardsOf(connection, book.url)),
            );
            return cards.reduce((total, book) => total + book.length, 0);
          },
          calendar: async (connection) =>
            (await calendars.list({ ...connection, home: connection.calendarsUrl as string }))
              .length,
          files: (connection) => gateway.used(connection, connection.filesUrl as string),
        },
      }),
      administration: createDavAdministrationSettings({ connections }),
    },
    providers: {
      ...createDavContactProviders({ service: contacts, sources: contactSources }),
      ...createDavCalendarProviders({ sources: calendarSources, calendars, refs }),
      ...createDavEventProviders({ service: events, sources: eventSources, refs }),
      ...createDavFileProviders({
        service: files,
        gateway,
        sources: fileSources,
        refs,
        changes: { entity: (input) => platform.changes.entity(input) },
      }),
    },
  });

  const app = createApiApp({
    publicUrl: config.publicUrl,
    routes: [
      platform.routes,
      createServerIconRoutes(),
      createDavHomeRoutes({
        appUrl: config.publicUrl,
        coreUrl: config.coreUrl,
        platformRoutes: platform.routes,
      }),
    ],
    // Other apps show the icons as the source's.
    crossOriginResources: ['/icons/'],
    logger,
  });
  return Object.assign(app, { connectionService, watch, trashExpiry });
}
