import { createTestBrowser } from '@ismou-workspace/test-kit';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { openCoreDatabase } from '../../../src/database/core-database';
import { apps } from '../../../src/modules/apps/app.entity';
import { appConsents } from '../../../src/modules/consents/app-consent.entity';
import { createNativeClientRepository } from '../../../src/modules/native-clients/native-client.repository';
import { act } from '../../support/core-settings';
import { startProviderApp } from '../../support/entity-consumer';
import { MANIFEST, refreshNative, signInNativeClient } from '../../support/native-client';
import {
  register,
  startTestCore,
  TEST_DATABASE_CONFIG,
  type TestCore,
} from '../../support/test-core';

/** The client the notes app declares in its manifest; the core fills in `apps: ['notes']`. */
const DECLARATION = {
  id: MANIFEST.id,
  name: MANIFEST.name,
  permissions: MANIFEST.permissions,
  redirectUris: MANIFEST.redirectUris,
};

const SCOPE = 'openid offline_access directory:read notes.note:read';

let earlier: ReturnType<typeof openCoreDatabase> | undefined;
let core: TestCore | undefined;
afterEach(async () => {
  await core?.close();
  earlier?.close();
  core = undefined;
  earlier = undefined;
});

describe('app-declared native clients', () => {
  it('suspends rather than drops the clients of an app an earlier core removed', async () => {
    // A core on an external database, restarted like an upgrade.
    const opened = openCoreDatabase(TEST_DATABASE_CONFIG);
    earlier = opened;
    core = await startTestCore({ database: opened.database });
    const browser = createTestBrowser();
    await register(core, browser, 'ada@example.com');
    const notes = await startProviderApp(core, browser, 'notes', 'Notes', {
      nativeClients: [DECLARATION],
    });
    const { tokens } = await signInNativeClient(core, browser, MANIFEST.id, { scope: SCOPE });

    // An earlier core removed the app without suspending its clients (this version fixes that):
    // mark it removed directly, the way that version left it.
    core.database
      .update(apps)
      .set({ removedAt: new Date(), removalRestores: { installation: false } })
      .where(eq(apps.id, 'notes'))
      .run();
    await notes.app.close();
    await core.close();

    core = await startTestCore({ database: opened.database });
    // Suspended, not dropped: it signs nobody in, but its consents stay for the restore.
    const stored = createNativeClientRepository(core.database).findAny(MANIFEST.id);
    expect(stored?.client.removedAt).not.toBeNull();
    expect(
      core.database
        .select()
        .from(appConsents)
        .all()
        .map((consent) => consent.appId),
    ).toContain(MANIFEST.id);
    expect((await refreshNative(core, MANIFEST.id, tokens.refresh_token)).status).toBe(401);

    const restored = await act(core, browser, 'administration', 'restore-app', {
      input: { app: 'notes' },
    });
    expect(restored.status).toBe(200);
    const { consent } = await signInNativeClient(core, browser, MANIFEST.id, {
      scope: SCOPE,
      inspect: true,
    });
    expect(consent?.newPermissions).toEqual([]);
  });

  it('leaves a declared client id to the first app that declared it', async () => {
    core = await startTestCore();
    const browser = createTestBrowser();
    await register(core, browser, 'ada@example.com');
    const notes = await startProviderApp(core, browser, 'notes', 'Notes', {
      nativeClients: [DECLARATION],
    });
    const { tokens } = await signInNativeClient(core, browser, MANIFEST.id, { scope: SCOPE });

    // Another app declaring the same client id is refused, not a steal: the first app keeps
    // the client, and its devices are not signed out.
    const jotter = await startProviderApp(core, browser, 'jotter', 'Jotter', {
      nativeClients: [DECLARATION],
    });
    try {
      const stored = createNativeClientRepository(core.database).findAny(MANIFEST.id);
      expect(stored?.manifest.apps).toEqual(['notes']);
      expect((await refreshNative(core, MANIFEST.id, tokens.refresh_token)).status).toBe(200);
    } finally {
      await jotter.app.close();
      await notes.app.close();
    }
  });
});
