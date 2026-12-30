import {
  APP_PROTOCOL_PATHS,
  SECURITY_EVENT_CONTENT_TYPE,
  SECURITY_EVENTS,
} from '@ismou-workspace/contracts';
import { createGuardedFetch } from '@ismou-workspace/server-kit';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { cleanAddress, permittedBy } from '../../../src/modules/connections/dav-discovery.service';
import { ADA, CORE_URL, createDavTestApp, GRACE } from '../../support/dav-test-app';

const account = (address: string) => ({
  kind: 'nextcloud' as const,
  address,
  username: 'ada',
  password: 'app-password',
  writable: true,
});

const reasonOf = (pending: Promise<unknown>) =>
  pending.then(
    () => 'connected',
    (error: { reason?: string; status?: number }) => error.reason ?? error.status,
  );

describe('addresses', () => {
  it('are cleaned of what a browser shows', () => {
    expect(cleanAddress('cloud.example.com')?.href).toBe('https://cloud.example.com/');
    expect(cleanAddress('https://cloud.example.com/nc/index.php/apps/files')?.href).toBe(
      'https://cloud.example.com/nc/',
    );
    expect(cleanAddress('https://ada:secret@example.com')).toBeUndefined();
    expect(cleanAddress('ftp://example.com')).toBeUndefined();
    expect(cleanAddress('  ')).toBeUndefined();
  });

  it('take the password to their own host only, iCloud to Apple’s', () => {
    const mine = permittedBy('other', 'https://dav.example.com/x');
    expect(mine(new URL('https://dav.example.com/y'))).toBe(true);
    expect(mine(new URL('https://evil.example.com/y'))).toBe(false);
    expect(mine(new URL('http://dav.example.com/y'))).toBe(false);
    const apple = permittedBy('icloud', '');
    expect(apple(new URL('https://p12-caldav.icloud.com/'))).toBe(true);
    expect(apple(new URL('https://icloud.com.evil.example/'))).toBe(false);
  });
});

describe('connecting a server', () => {
  it('finds what a Nextcloud holds, and keeps no password in the clear', async () => {
    const test = createDavTestApp();

    const connection = await test.connect();

    expect(connection).toMatchObject({
      name: 'Nextcloud',
      contactsUrl: 'https://cloud.example.com/remote.php/dav/addressbooks/users/ada/',
      calendarsUrl: 'https://cloud.example.com/remote.php/dav/calendars/ada/',
      filesUrl: 'https://cloud.example.com/remote.php/dav/files/ada/',
      principalUrl: 'https://cloud.example.com/remote.php/dav/principals/users/ada/',
    });
    expect(connection.id).toMatch(/^[a-z0-9]{10}$/);
    const [stored] = test.database.all<{ password: string }>(
      sql`SELECT password FROM dav_connections`,
    );
    expect(stored?.password).toMatch(/^v1\./);
    expect(JSON.stringify(test.database.all(sql`SELECT * FROM dav_connections`))).not.toContain(
      'app-password',
    );
    expect((await test.connect({ accountId: GRACE })).name).toBe('Nextcloud');
  });

  it('finds an iCloud account’s contacts and calendars, and no files', async () => {
    const test = createDavTestApp({ server: { kind: 'icloud' } });
    // Apple's two hosts, one server here.
    const connection = await test.connect();

    expect(connection).toMatchObject({ name: 'iCloud', filesUrl: null });
    expect(connection.calendarsUrl).toContain('/1234/calendars/');
  });

  it('finds another server from its address, through .well-known', async () => {
    const test = createDavTestApp({ server: { kind: 'plain' } });

    const connection = await test.connect();

    expect(connection).toMatchObject({
      name: 'dav.example.com',
      calendarsUrl: 'https://dav.example.com/dav/calendars/ada/',
    });
    expect(connection.filesUrl).toBe('https://dav.example.com/dav/files/ada/');
    expect(test.server.log()).toContain('PROPFIND /.well-known/caldav');
  });

  it('says a refused password, a silent server and an address with nothing', async () => {
    const test = createDavTestApp();
    const service = test.app.connectionService;

    expect(
      await reasonOf(service.connect(ADA, { ...account(test.server.address), password: 'wrong' })),
    ).toBe('password');
    expect(await reasonOf(service.connect(ADA, account('https://elsewhere.example.net')))).toBe(
      'nothing',
    );
    test.server.state.offline = true;
    expect(await reasonOf(service.connect(ADA, account(test.server.address)))).toBe('silent');
  });

  it('refuses a private address, without sending the password there', async () => {
    const test = createDavTestApp({ serverFetch: createGuardedFetch() });

    for (const address of ['https://127.0.0.1', 'https://192.168.0.4', 'http://example.com']) {
      expect(await reasonOf(test.app.connectionService.connect(ADA, account(address)))).toBe(
        'private',
      );
    }
  });

  it('keeps ten connections at most, never the same account twice', async () => {
    const test = createDavTestApp();
    await test.connect();

    expect(await reasonOf(test.connect())).toBe(409);
    for (let number = 0; number < 9; number += 1) {
      await test.app.connectionService.rename(
        ADA,
        test.app.connectionService.list(ADA)[number]?.id ?? '',
        `Server ${number}`,
      );
      test.database.run(
        sql`UPDATE dav_connections SET principal_url = ${`x${number}`} WHERE principal_url LIKE '%principals%'`,
      );
      await test.connect();
    }
    expect(test.app.connectionService.list(ADA)).toHaveLength(10);
    expect(await reasonOf(test.connect())).toBe(409);
  });

  it('stops asking a server that refused the password, until a new one is accepted', async () => {
    const test = createDavTestApp();
    const connection = await test.connect();
    const service = test.app.connectionService;
    test.server.state.password = 'changed';

    const client = service.client(connection);
    await client.request(connection.calendarsUrl ?? '', { method: 'PROPFIND' });

    expect(service.find(ADA, connection.id)?.problem).toBe('refused');
    expect(() => service.client(connection)).toThrow('refused the password');
    await expect(service.setPassword(ADA, connection.id, 'still wrong')).rejects.toMatchObject({
      status: 401,
    });
    await service.setPassword(ADA, connection.id, 'changed');
    expect(service.find(ADA, connection.id)?.problem).toBeNull();
  });

  it('tells a server that stopped responding', async () => {
    const test = createDavTestApp();
    const connection = await test.connect();
    const service = test.app.connectionService;
    test.server.state.offline = true;

    await service
      .client(connection)
      .request(connection.calendarsUrl ?? '')
      .catch(() => undefined);

    expect(service.isNotResponding(connection.id)).toBe(true);
  });

  it('forgets a deleted account’s connections', async () => {
    const test = createDavTestApp();
    await test.connect();

    const response = await test.app.request(APP_PROTOCOL_PATHS.events, {
      method: 'POST',
      headers: { 'content-type': SECURITY_EVENT_CONTENT_TYPE },
      body: await test.core.securityEvent(SECURITY_EVENTS.accountDeleted, ADA),
    });

    expect(response.status).toBe(202);
    expect(test.app.connectionService.list(ADA)).toEqual([]);
  });

  it('serves the icons of the kinds, and leads to Settings from its root', async () => {
    const { app } = createDavTestApp();

    for (const name of ['nextcloud', 'icloud', 'other']) {
      const icon = await app.request(`/icons/${name}.svg`);
      expect(icon.headers.get('content-type')).toContain('image/svg+xml');
    }
    expect((await app.request('/icons/__proto__')).status).toBe(404);
    const root = await app.request('/');
    expect(root.headers.get('location')).toBe(`${CORE_URL}/settings/sources/dav`);
  });
});
