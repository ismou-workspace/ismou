import { isDeepStrictEqual } from 'node:util';
import type { NativeClientDeclaration } from '@ismou-workspace/contracts';
import type { EnrolledNativeClient, NativeClientManifest } from '@ismou-workspace/core-contracts';
import type { Logger } from '@ismou-workspace/server-kit';
import { HTTPException } from 'hono/http-exception';
import type { RecordActivity } from '../activity/activity-log.service';
import type { AppRepository } from '../apps/app.repository';
import { ARTEMIS_APP_ID } from '../artemis/platform';
import type { AppConsentRepository } from '../consents/app-consent.repository';
import type { NativeClientRepository, RegisteredNativeClient } from './native-client.repository';

/** Ismou's Android apps, one client (`built-in-native-clients.json`): the phone hears of its own. */
export const ANDROID_CLIENT_ID = 'ismou-mobile';

export interface NativeClientServiceOptions {
  clients: NativeClientRepository;
  /** Apps and native clients share one namespace of client ids. */
  apps: Pick<AppRepository, 'find' | 'list'>;
  /** Drops every grant and token issued to a client (its client id): its devices sign in again. */
  revokeClient: (clientId: string) => void;
  consents: Pick<AppConsentRepository, 'deleteByApp'>;
  /** How many devices are signed in with a client. */
  countDevices: (clientId: string) => number;
  /** Writes to the activity log (never throws). */
  recordActivity: RecordActivity;
  /**
   * The native clients every core enrolls (`built-in-native-clients.json`, Ismou's own Android
   * apps): enrolled at start, again when their manifest changes, unless removed.
   */
  builtIns: readonly NativeClientManifest[];
  logger?: Logger;
}

const activityDetails = (manifest: NativeClientManifest) => ({
  kind: manifest.kind,
  name: manifest.name,
  permissions: manifest.permissions,
});

/**
 * The registry of native clients (see "Native clients" in docs/architecture/authentication.md):
 * enrollment of a manifest an administrator pasted, of the clients apps declare in their
 * manifests, and revocation. A native client has no address the core could read a manifest from
 * or push events to: what the administrator pasted is in force until it is enrolled again.
 */
export function createNativeClientService({
  clients,
  apps,
  revokeClient,
  consents,
  countDevices,
  recordActivity,
  builtIns,
  logger,
}: NativeClientServiceOptions) {
  const builtInIds = new Set(builtIns.map(({ id }) => id));

  /** The app whose manifest declares a client, when an app provides it. */
  function providedByOf(clientId: string): string | null {
    for (const { app, manifest } of apps.list()) {
      if (manifest.nativeClients?.some((declaration) => declaration.id === clientId)) {
        return app.id;
      }
    }
    return null;
  }

  /** The ids of the native clients enrolled apps declare in their manifests. */
  function appDeclaredIds(): Set<string> {
    const ids = new Set<string>();
    for (const { manifest } of apps.list()) {
      for (const declaration of manifest.nativeClients ?? []) ids.add(declaration.id);
    }
    return ids;
  }

  const withSource = (client: EnrolledNativeClient): EnrolledNativeClient => ({
    ...client,
    builtIn: builtInIds.has(client.id),
    providedBy: providedByOf(client.id),
    devices: countDevices(client.id),
  });

  /** Stores an enrollment; one replacing another drops the old one's grants and consents. */
  function store(manifest: NativeClientManifest, enrolledBy: string | null) {
    const replaced = clients.findAny(manifest.id);
    const { client } = clients.enroll(manifest, enrolledBy);
    if (replaced) {
      revokeClient(client.id);
      consents.deleteByApp(client.id);
    }
    recordActivity({
      action: 'app:enrolled',
      accountId: enrolledBy,
      appId: client.id,
      details: activityDetails(manifest),
    });
    return withSource(client);
  }

  /** Enrolls the built-in native clients missing, or whose manifest this core changed. */
  function enrollBuiltIns() {
    for (const manifest of builtIns) {
      const stored = clients.findAny(manifest.id);
      // One an administrator removed stays so.
      if (stored?.client.removedAt || isDeepStrictEqual(stored?.manifest, manifest)) continue;
      if (apps.find(manifest.id)) {
        logger?.warn(
          { client: manifest.id },
          'An app is enrolled with the id of a built-in client',
        );
        continue;
      }
      store(manifest, null);
    }
  }
  enrollBuiltIns();

  return {
    list(): EnrolledNativeClient[] {
      return clients.list().map(({ client }) => withSource(client));
    },

    find(clientId: string): RegisteredNativeClient | undefined {
      const registered = clients.find(clientId);
      return registered && { ...registered, client: withSource(registered.client) };
    },

    /**
     * Enrolls a native client. Enrolling its id again replaces it: its grants and consents go,
     * devices sign in again and accounts allow it again.
     */
    enroll(manifest: NativeClientManifest, enrolledBy: string): EnrolledNativeClient {
      if (manifest.id === ARTEMIS_APP_ID) {
        throw new HTTPException(409, { message: 'Artemis is part of the core.' });
      }
      if (apps.find(manifest.id)) {
        throw new HTTPException(409, { message: `An app is enrolled as ${manifest.id}.` });
      }
      if (builtInIds.has(manifest.id)) {
        throw new HTTPException(409, { message: `Ismou enrolls ${manifest.id} itself.` });
      }
      if (appDeclaredIds().has(manifest.id)) {
        throw new HTTPException(409, {
          message: `The app that provides ${manifest.id} enrolls it itself.`,
        });
      }
      return store(manifest, enrolledBy);
    },

    /**
     * Syncs the native clients an app declares in its manifest: enrolled when missing, enrolled
     * again when the declaration changed, left removed when an administrator removed them.
     * Called by the app service each time the app's manifest enters force.
     */
    syncFromApp(appId: string, declarations: readonly NativeClientDeclaration[]) {
      for (const declaration of declarations) {
        const manifest: NativeClientManifest = {
          kind: 'native',
          ...declaration,
          apps: [appId],
        };
        const stored = clients.findAny(manifest.id);
        // One an administrator removed stays so.
        if (stored?.client.removedAt || isDeepStrictEqual(stored?.manifest, manifest)) continue;
        if (apps.find(manifest.id)) {
          logger?.warn(
            { client: manifest.id, app: appId },
            'An app is enrolled with the id of a declared native client',
          );
          continue;
        }
        if (builtInIds.has(manifest.id)) {
          logger?.warn(
            { client: manifest.id, app: appId },
            'A built-in client id is declared by an app',
          );
          continue;
        }
        store(manifest, null);
      }
    },

    /** Revokes every native client an app declared, when the app itself is revoked. */
    revokeFromApp(appId: string, revokedBy: string | null) {
      for (const { client, manifest } of clients.list()) {
        if (!manifest.apps?.includes(appId)) continue;
        if (client.removedAt) continue;
        clients.markRemoved(client.id);
        revokeClient(client.id);
        consents.deleteByApp(client.id);
        recordActivity({
          action: 'app:revoked',
          accountId: revokedBy,
          appId: client.id,
          details: activityDetails(manifest),
        });
      }
    },

    /**
     * Removes a native client, built-in or not: its consents, grants and tokens go with it, and
     * it stays listed until enrolled again.
     */
    revoke(clientId: string, revokedBy: string) {
      const registered = clients.find(clientId);
      if (!registered) throw new HTTPException(404, { message: 'Native client not found.' });
      clients.markRemoved(clientId);
      revokeClient(clientId);
      consents.deleteByApp(clientId);
      recordActivity({
        action: 'app:revoked',
        accountId: revokedBy,
        appId: clientId,
        details: activityDetails(registered.manifest),
      });
    },

    /** Enrolls a removed client again, as it was: its devices sign in again. */
    restore(clientId: string, restoredBy: string): EnrolledNativeClient {
      const registered = clients.findAny(clientId);
      if (!registered?.client.removedAt) {
        throw new HTTPException(404, { message: 'Native client not found.' });
      }
      return store(registered.manifest, restoredBy);
    },
  };
}

export type NativeClientService = ReturnType<typeof createNativeClientService>;
