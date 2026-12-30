import { resolve } from 'node:path';
import { createTestCore } from '@ismou-workspace/app-server/testing';
import {
  APP_PROTOCOL_PATHS,
  type EntityPointer,
  fillPath,
  type Locale,
  type SettingsOverview,
  type SettingsPage,
  type SettingsScope,
  type SettingsValues,
  type TypePermission,
} from '@ismou-workspace/contracts';
import { createSecretBox, IN_MEMORY_DATABASE, loadSecretKey } from '@ismou-workspace/server-kit';
import type { Hono } from 'hono';
import { openDavDatabase } from '../../src/database/dav-database';
import { createDavApp } from '../../src/dav.app';
import { loadDavConfig } from '../../src/dav.config';
import { createFakeDav, type FakeDav, type FakeDavOptions } from './fake-dav';

export const PUBLIC_URL = 'http://localhost:4950';
export const CORE_URL = 'http://localhost:4000';
export const ADA = '0a7d3c52-6f1e-4b8a-9c2d-1e4f5a6b7c8d';
export const GRACE = '5b9e1f37-2c4d-4e6f-8a1b-3c5d7e9f0a2b';

export interface ProviderRequest {
  permission: TypePermission;
  ownerId?: string;
  actorId?: string;
  within?: EntityPointer;
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
}

export interface SettingsRequest {
  scope?: SettingsScope;
  accountId?: string;
  locale?: Locale;
  of?: string;
  page?: string;
  method?: string;
  body?: unknown;
}

/** The path of every entity of a type, or of one, at the bridge as a provider. */
export const providedPath = (type: string, entityId?: string) =>
  entityId === undefined
    ? fillPath(APP_PROTOCOL_PATHS.providedEntities, { type })
    : fillPath(APP_PROTOCOL_PATHS.providedEntity, { type, entityId });

/** The bridge with a test core, and a fake server (or the one given, as its `fetch`). */
export function createDavTestApp({
  server: options = {},
  serverFetch,
  routes,
}: {
  /** What the core answers besides (entities of other apps). */
  routes?: Hono;
  server?: FakeDavOptions;
  serverFetch?: typeof fetch;
} = {}) {
  const { database } = openDavDatabase({
    databasePath: IN_MEMORY_DATABASE,
    migrationsFolder: resolve(import.meta.dirname, '../../drizzle'),
  });
  const config = loadDavConfig({ PUBLIC_URL, CORE_URL });
  const core = createTestCore({ coreUrl: CORE_URL, appId: 'dav', ...(routes && { routes }) });
  const server: FakeDav = createFakeDav(options);
  const secrets = createSecretBox(loadSecretKey({ databasePath: IN_MEMORY_DATABASE }));
  const app = createDavApp({
    database,
    config,
    secrets,
    fetch: core.fetch,
    serverFetch: serverFetch ?? server.fetch,
  });

  /** Connects the fake server for Ada: the connection. */
  const connect = ({ accountId = ADA, writable = true } = {}) =>
    app.connectionService.connect(accountId, {
      kind: options.kind === 'plain' ? 'other' : (options.kind ?? 'nextcloud'),
      address: server.address,
      username: 'ada',
      password: 'app-password',
      writable,
    });

  /** A call of the core to the bridge as a provider, for Ada unless told otherwise. */
  async function asCore(
    path: string,
    { permission, ownerId = ADA, actorId, within, method = 'GET', body, headers }: ProviderRequest,
  ) {
    const token = await core.providerToken({ ownerId, actorId, permission, within });
    const form = body instanceof FormData;
    return app.request(path, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...headers,
        ...(body !== undefined && !form && { 'content-type': 'application/json' }),
      },
      ...(body !== undefined && { body: form ? body : JSON.stringify(body) }),
    });
  }

  /** A call of the core about the bridge's settings. */
  async function settings(
    path: string,
    {
      scope = 'account',
      accountId = ADA,
      locale = 'en',
      of,
      method = 'GET',
      body,
      page = 'main',
    }: SettingsRequest = {},
  ) {
    const token = await core.settingsToken({ accountId, scope });
    const query = new URLSearchParams({ locale, ...(of && { of }) });
    return app.request(`${fillPath(path, { scope, page })}?${query}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body !== undefined && { 'content-type': 'application/json' }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  }

  const settingsPage = async (request?: SettingsRequest) =>
    (await (await settings(APP_PROTOCOL_PATHS.settingsPage, request)).json()) as SettingsPage;
  const overview = async (request?: SettingsRequest) =>
    (await (
      await settings(APP_PROTOCOL_PATHS.settingsOverview, request)
    ).json()) as SettingsOverview;
  const act = (action: string, request: SettingsRequest & { input?: SettingsValues } = {}) =>
    settings(APP_PROTOCOL_PATHS.settingsAction.replace(':action', action), {
      ...request,
      method: 'POST',
      body: { input: request.input ?? {} },
    });
  const save = (values: SettingsValues, request: SettingsRequest = {}) =>
    settings(APP_PROTOCOL_PATHS.settingsPage, { ...request, method: 'PATCH', body: { values } });

  return {
    app,
    core,
    server,
    database,
    secrets,
    connect,
    asCore,
    settingsPage,
    overview,
    act,
    save,
  };
}
