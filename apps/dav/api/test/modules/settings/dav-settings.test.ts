import {
  type SettingsBlock,
  type SettingsPage,
  SettingsPageSchema,
} from '@ismou-workspace/contracts';
import { createGuardedFetch } from '@ismou-workspace/server-kit';
import { describe, expect, it } from 'vitest';
import { ADA, createDavTestApp, GRACE } from '../../support/dav-test-app';

const notices = (page: SettingsPage) =>
  page.blocks.flatMap((block) => (block.block === 'notice' ? [block.title] : []));
const fields = (page: SettingsPage) =>
  page.blocks.flatMap((block) => (block.block === 'section' ? (block.fields ?? []) : []));
const list = (page: SettingsPage) =>
  page.blocks.find(
    (block): block is Extract<SettingsBlock, { block: 'list' }> => block.block === 'list',
  );

const nextcloud = {
  address: 'https://cloud.example.com',
  username: 'ada',
  password: 'app-password',
};

async function connected() {
  const test = createDavTestApp();
  const answer = (await (await test.act('connect-nextcloud', { input: nextcloud })).json()) as {
    goTo: { of: string };
    message: string;
  };
  const of = answer.goTo.of;
  return { ...test, of, answer, page: () => test.settingsPage({ page: 'connection', of }) };
}

describe('the settings of other servers', () => {
  it('say nothing is connected, and offer the three kinds', async () => {
    const test = createDavTestApp();

    const page = await test.settingsPage();

    expect(SettingsPageSchema.safeParse(page).success).toBe(true);
    expect(list(page)?.actions?.map(({ label }) => label)).toEqual([
      'Nextcloud',
      'iCloud',
      'Another server',
    ]);
    expect(await test.overview()).toEqual({
      summary: 'Not connected',
      entries: [
        { label: 'Nextcloud', page: 'main', keywords: ['source-add'] },
        { label: 'iCloud', page: 'main', keywords: ['source-add'] },
        { label: 'Another server', page: 'main', keywords: ['source-add'] },
      ],
    });
  });

  it('connect a server, listed with what it brings', async () => {
    const test = await connected();

    expect(test.answer.message).toBe('Nextcloud connected in every app');
    expect(list(await test.settingsPage())?.items).toMatchObject([
      { title: 'Nextcloud', description: 'ada, contacts, calendars, files' },
    ]);
    expect((await test.overview()).entries[0]).toMatchObject({
      label: 'Nextcloud',
      page: 'connection',
      of: test.of,
      keywords: ['source'],
    });
    expect((await test.overview({ locale: 'fr' })).summary).toBe('1 relié');
  });

  it('say on the right field why a server can’t be connected', async () => {
    const test = createDavTestApp();
    const refused = await test.act('connect-nextcloud', {
      input: { ...nextcloud, password: 'wrong' },
    });
    const nothing = await test.act('connect-nextcloud', {
      input: { ...nextcloud, address: 'https://other.example.net' },
    });
    const guarded = createDavTestApp({ serverFetch: createGuardedFetch() });
    const local = await guarded.act('connect-other', {
      input: { ...nextcloud, address: 'https://192.168.0.4' },
      locale: 'fr',
    });

    expect(await refused.json()).toMatchObject({
      error: { fields: { password: 'The server refused this user name or password.' } },
    });
    expect(await nothing.json()).toMatchObject({
      error: { fields: { address: expect.stringContaining('No contacts') } },
    });
    expect(await local.json()).toMatchObject({
      error: { fields: { address: expect.stringContaining('réseau privé') } },
    });
  });

  it('show a connection’s page, its services switched one by one', async () => {
    const test = await connected();
    const home = `${test.server.addressBooks}contacts/`;
    test.server.put(home, { type: 'addressbook' });

    const page = await test.page();

    expect(SettingsPageSchema.safeParse(page).success).toBe(true);
    expect(page.title).toBe('Nextcloud');
    expect(fields(page)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'contacts', value: true, hint: '0 contacts' }),
        expect.objectContaining({ id: 'files', value: true, hint: '1 kB' }),
        expect.objectContaining({ id: 'writable', value: true }),
      ]),
    );
    expect((await test.save({ files: false }, { page: 'connection', of: test.of })).status).toBe(
      200,
    );
    expect(fields(await test.page())).toContainEqual(
      expect.objectContaining({ id: 'files', value: false }),
    );
    expect(list(await test.settingsPage())?.items[0]?.description).toBe('ada, contacts, calendars');
  });

  it('make a connection read-only, and ask before giving writes back', async () => {
    const test = await connected();

    await test.save({ writable: false }, { page: 'connection', of: test.of });

    const page = await test.page();
    expect(fields(page)).toContainEqual(expect.objectContaining({ id: 'read-only' }));
    expect(JSON.stringify(page)).toContain('Let Ismou edit Nextcloud?');
    expect(list(await test.settingsPage())?.items[0]?.status?.label).toBe('Read-only access');
    await test.act('allow-changes', { page: 'connection', of: test.of });
    expect(fields(await test.page())).toContainEqual(expect.objectContaining({ id: 'writable' }));
  });

  it('ask for the password a server refused, and take only a right one', async () => {
    const test = await connected();
    test.server.state.password = 'changed';
    await test.page();

    const page = await test.page();

    expect(notices(page)).toEqual(['Nextcloud refused the password']);
    expect((await test.overview()).attention).toEqual({
      tone: 'danger',
      label: 'Password refused',
    });
    const at = { page: 'connection', of: test.of };
    const wrong = await test.act('set-password', { ...at, input: { password: 'no' } });
    expect(wrong.status).toBe(422);
    const right = await test.act('set-password', { ...at, input: { password: 'changed' } });
    expect(right.status).toBe(200);
    expect(notices(await test.page())).toEqual([]);
  });

  it('say a server that doesn’t answer', async () => {
    const test = await connected();
    test.server.state.offline = true;

    const page = await test.page();

    expect(notices(page)).toEqual(['Nextcloud isn’t responding']);
    expect(page.refreshAfter).toBe(30);
    expect((await test.overview()).attention?.label).toBe('Not responding');
  });

  it('rename and remove a connection, only the account’s own', async () => {
    const test = await connected();
    const at = { page: 'connection', of: test.of };

    await test.act('rename', { ...at, input: { name: 'Home' } });
    expect((await test.page()).title).toBe('Home');

    const theirs = await test.act('remove', { ...at, accountId: GRACE });
    expect(theirs.status).toBe(404);
    const removed = await test.act('remove', at);
    expect(await removed.json()).toEqual({
      message: 'Home removed. Nothing was deleted from it',
      goTo: { page: 'main' },
    });
    expect(test.app.connectionService.list(ADA)).toEqual([]);
  });

  it('say what a server that can’t search can’t do', async () => {
    const test = createDavTestApp({ server: { kind: 'plain' } });
    const connection = await test.connect();

    const page = await test.settingsPage({ page: 'connection', of: connection.id });

    expect(JSON.stringify(page)).toContain('can’t list recent files');
  });
});

describe('servers on the administrator’s network', () => {
  const admin = { scope: 'administration' as const, accountId: GRACE };

  it('are names, kept lower case', async () => {
    const test = createDavTestApp();
    expect((await test.overview(admin)).summary).toBe('Internet only');

    const saved = await test.save({ hosts: ['NAS.local', '192.168.0.4'] }, admin);

    expect(saved.status).toBe(200);
    expect(fields(await test.settingsPage(admin))).toMatchObject([
      { id: 'hosts', value: ['192.168.0.4', 'nas.local'] },
    ]);
    expect((await test.overview(admin)).summary).toBe('2 allowed on your network');
  });

  it('refuse anything but a name', async () => {
    const test = createDavTestApp();

    for (const host of ['https://nas.local', 'nas.local/x', 'a b', 'nas.local:80']) {
      expect((await test.save({ hosts: [host] }, admin)).status).toBe(422);
    }
  });
});
