import { isDeepStrictEqual } from 'node:util';
import type { NativeClientDeclaration } from '@ismou-workspace/contracts';
import type { NativeClientManifest } from '@ismou-workspace/core-contracts';
import type { Logger } from '@ismou-workspace/server-kit';
import type { RecordActivity } from '../activity/activity-log.service';
import type { AppRepository } from '../apps/app.repository';
import type { AppConsentRepository } from '../consents/app-consent.repository';
import type { NativeClientRepository, RegisteredNativeClient } from './native-client.repository';

/** Ismou's Android apps, one client (built-in-native-clients.ts): the phone hears of its own. */
export const ANDROID_CLIENT_ID = 'ismou-mobile';

export interface NativeClientServiceOptions {
  clients: NativeClientRepository;
  /** Apps and native clients share one namespace of client ids. */
  apps: Pick<AppRepository, 'find' | 'list' | 'findRemoved' | 'listRemovedBefore'>;
  /** Drops every grant and token issued to a client (its client id): its devices sign in again. */
  revokeClient: (clientId: string) => void;
  consents: Pick<AppConsentRepository, 'deleteByApp'>;
  /** Writes to the activity log (never throws). */
  recordActivity: RecordActivity;
  /**
   * The native clients the core itself declares (built-in-native-clients.ts, Ismou's own Android
   * apps): enrolled at start, enrolled again when a newer core changes them, dropped when a
   * newer core removes them.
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
 * the clients the core declares and the ones apps declare in their manifests (`nativeClients`),
 * enrolled, updated and dropped with what declares them. A native client has no address the
 * core could read a manifest from or push events to.
 */
export function createNativeClientService({
  clients,
  apps,
  revokeClient,
  consents,
  recordActivity,
  builtIns,
  logger,
}: NativeClientServiceOptions) {
  const builtInIds = new Set(builtIns.map(({ id }) => id));

  /** The app whose manifest in force declares a client, when an app provides it. */
  function providedByOf(clientId: string): string | null {
    for (const { app, manifest } of apps.list()) {
      if (manifest.nativeClients?.some((declaration) => declaration.id === clientId)) {
        return app.id;
      }
    }
    return null;
  }

  /**
   * The removed (undoable) app whose manifest declares a client, when one does: an app an
   * earlier core removed without suspending its clients, still within the undo window.
   */
  function removedDeclarerOf(clientId: string): string | null {
    for (const id of apps.listRemovedBefore(new Date())) {
      const removed = apps.findRemoved(id);
      if (removed?.manifest.nativeClients?.some((declaration) => declaration.id === clientId)) {
        return id;
      }
    }
    return null;
  }

  /**
   * Whether a stored manifest is a client app `appId` declared: the core writes the declaring
   * app as the only app its declared clients call. The core's own clients are left to it.
   */
  const declaredByApp = (manifest: NativeClientManifest, appId: string) => {
    const calling = manifest.apps ?? [];
    return !builtInIds.has(manifest.id) && calling.length === 1 && calling[0] === appId;
  };

  /** The stored clients app `appId` declared, removed ones included. */
  const declaredClientsOf = (appId: string) =>
    clients.list().filter(({ manifest }) => declaredByApp(manifest, appId));

  /**
   * Stores an enrollment; a different manifest behind the same id is another client: the old
   * one's grants and consents go, and its devices sign in again.
   */
  function store(manifest: NativeClientManifest, enrolledBy: string | null) {
    const replaced = clients.findAny(manifest.id);
    const { client } = clients.enroll(manifest, enrolledBy);
    if (replaced && !isDeepStrictEqual(replaced.manifest, manifest)) {
      revokeClient(client.id);
      consents.deleteByApp(client.id);
    }
    recordActivity({
      action: 'app:enrolled',
      accountId: enrolledBy,
      appId: client.id,
      details: activityDetails(manifest),
    });
    return client;
  }

  /** Drops a client for good: it signs nobody in, and its consents, grants and tokens go. */
  function remove(clientId: string, manifest: NativeClientManifest, removedBy: string | null) {
    clients.markRemoved(clientId);
    revokeClient(clientId);
    consents.deleteByApp(clientId);
    recordActivity({
      action: 'app:revoked',
      accountId: removedBy,
      appId: clientId,
      details: activityDetails(manifest),
    });
  }

  /** Suspends a client: it signs nobody in until enrolled again. Consents stay. */
  function suspend(clientId: string, manifest: NativeClientManifest, removedBy: string | null) {
    clients.markRemoved(clientId);
    revokeClient(clientId);
    recordActivity({
      action: 'app:revoked',
      accountId: removedBy,
      appId: clientId,
      details: activityDetails(manifest),
    });
  }

  /** The clients an app declares, as its manifest in force has them. */
  function syncFromApp(appId: string, declarations: readonly NativeClientDeclaration[]) {
    const declared = new Set(declarations.map(({ id }) => id));
    for (const declaration of declarations) {
      const manifest: NativeClientManifest = { kind: 'native', ...declaration, apps: [appId] };
      const stored = clients.findAny(manifest.id);
      if (stored && !stored.client.removedAt && isDeepStrictEqual(stored.manifest, manifest)) {
        continue;
      }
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
      // The first app to declare an id owns it: a later declarer is refused, not a steal.
      const declarer = providedByOf(manifest.id);
      if (declarer && declarer !== appId) {
        logger?.warn(
          { client: manifest.id, app: appId, declarer },
          'Another app declares this native client id first',
        );
        continue;
      }
      store(manifest, null);
    }
    // A declaration the manifest dropped takes its client with it.
    for (const { client, manifest } of declaredClientsOf(appId)) {
      if (client.removedAt || declared.has(client.id)) continue;
      remove(client.id, manifest, null);
    }
  }

  /**
   * Suspends the clients an app declared when the app itself is removed (undoable): they sign
   * nobody in until the app is restored. Consents stay, as the app's own do.
   */
  function suspendFromApp(appId: string, removedBy: string | null) {
    for (const { client, manifest } of declaredClientsOf(appId)) {
      if (client.removedAt) continue;
      suspend(client.id, manifest, removedBy);
    }
  }

  /** Revokes every native client an app declared, when the app itself is revoked for good. */
  function revokeFromApp(appId: string, revokedBy: string | null) {
    for (const { client, manifest } of declaredClientsOf(appId)) {
      if (client.removedAt) continue;
      remove(client.id, manifest, revokedBy);
    }
  }

  /**
   * Enrolls the clients the core and the enrolled apps declare, and drops the ones nothing
   * declares any more: a declaration a newer core removed, an app's declaration dropped while
   * it was away, a manifest an administrator pasted into an earlier core. A client whose
   * declaring app is only removed (undoable) is suspended rather than dropped.
   */
  function syncDeclared() {
    for (const manifest of builtIns) {
      const stored = clients.findAny(manifest.id);
      if (stored && !stored.client.removedAt && isDeepStrictEqual(stored.manifest, manifest)) {
        continue;
      }
      if (apps.find(manifest.id)) {
        logger?.warn(
          { client: manifest.id },
          'An app is enrolled with the id of a built-in client',
        );
        continue;
      }
      store(manifest, null);
    }
    for (const { app, manifest } of apps.list()) {
      syncFromApp(app.id, manifest.nativeClients ?? []);
    }
    for (const { client, manifest } of clients.list()) {
      if (client.removedAt || builtInIds.has(client.id) || providedByOf(client.id)) continue;
      // A client whose declaring app is only removed (undoable) is suspended, not dropped:
      // restoring the app brings it back with its consents, as removing it now does.
      if (removedDeclarerOf(client.id)) {
        suspend(client.id, manifest, null);
        continue;
      }
      remove(client.id, manifest, null);
    }
  }
  syncDeclared();

  return {
    find(clientId: string): RegisteredNativeClient | undefined {
      return clients.find(clientId);
    },
    syncFromApp,
    suspendFromApp,
    revokeFromApp,
  };
}

export type NativeClientService = ReturnType<typeof createNativeClientService>;
