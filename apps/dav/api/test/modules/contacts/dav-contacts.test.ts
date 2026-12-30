import { ContactSchema } from '@ismou-workspace/contacts-contracts';
import type { ProviderEntity, ProviderEntityList } from '@ismou-workspace/contracts';
import { describe, expect, it } from 'vitest';
import { cardLines, readCard, writeCard } from '../../../src/modules/contacts/vcard.mapper';
import { ADA, createDavTestApp, GRACE, providedPath } from '../../support/dav-test-app';

const CONTACT = 'contacts.contact';
const contacts = providedPath(CONTACT);
const READ = 'contacts.contact:read';
const WRITE = 'contacts.contact:write';

const card = (...lines: string[]) =>
  ['BEGIN:VCARD', 'VERSION:3.0', ...lines, 'END:VCARD', ''].join('\r\n');

const NEXTCLOUD = card(
  'PRODID:-//Sabre//Sabre VObject 4.5.4//EN',
  'UID:grace-1',
  'FN:Grace Hopper',
  'N:Hopper;Grace;;;',
  'EMAIL;TYPE=HOME:grace@example.com',
  'CATEGORIES:Friends,Starred',
  'X-SOCIALPROFILE;TYPE=twitter:https://twitter.com/grace',
  'REV:20260101T000000Z',
);

const ICLOUD = card(
  'UID:alan-1',
  'N:Turing;Alan;;;',
  'FN:Alan Turing',
  'item1.TEL;type=pref:+44 20 7946 0000',
  'item1.X-ABLabel:Bletchley',
  'item2.X-CUSTOM:kept',
  'item2.X-ABLabel:Custom thing',
  'PHOTO;ENCODING=b;TYPE=JPEG:/9j/4AAQSkZJRg==',
  'BDAY;X-APPLE-OMIT-YEAR=1604:1604-06-23',
);

const OLD = [
  'BEGIN:VCARD',
  'VERSION:2.1',
  'N;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:D=C3=BCrer;Albrecht',
  'TEL;HOME;VOICE:+49 911 0000',
  'NOTE;ENCODING=QUOTED-PRINTABLE:Line one=0D=0A=',
  'line two',
  'END:VCARD',
  '',
].join('\r\n');

describe('a vCard', () => {
  it('of 2.1 is read, its quoted-printable values included', () => {
    const read = readCard(OLD);

    expect(read?.fields).toMatchObject({
      firstName: 'Albrecht',
      lastName: 'Dürer',
      note: 'Line one\nline two',
      phones: [{ number: '+49 911 0000', type: 'home' }],
    });
  });

  it('keeps what the bridge doesn’t know, however often it is changed', () => {
    let text = NEXTCLOUD;
    for (const nickname of ['Amazing', 'Admiral']) {
      const read = readCard(text);
      text = writeCard(
        {
          fields: { ...(read as NonNullable<typeof read>).fields, nickname },
          starred: true,
          uid: 'grace-1',
        },
        text,
      );
    }

    expect(text).toContain('X-SOCIALPROFILE;TYPE=twitter:https://twitter.com/grace');
    expect(text).toContain('PRODID:-//Sabre');
    expect(text).toContain('REV:20260101T000000Z');
    expect(text).toContain('CATEGORIES:Friends,Starred');
    expect(text.match(/NICKNAME/g)).toHaveLength(1);
    expect(readCard(text)?.fields.nickname).toBe('Admiral');
  });

  it('keeps Apple’s groups and photos, and numbers its own after them', () => {
    const read = readCard(ICLOUD) as NonNullable<ReturnType<typeof readCard>>;
    expect(read.fields.birthday).toBe('--06-23');

    const text = writeCard({ fields: read.fields, starred: false, uid: 'alan-1' }, ICLOUD);
    const lines = cardLines(text);

    expect(text).toContain('item2.X-CUSTOM:kept');
    expect(text).toContain('item2.X-ABLabel:Custom thing');
    expect(text).toContain('PHOTO;ENCODING=b;TYPE=JPEG:/9j/4AAQSkZJRg==');
    const groups = lines.filter((line) => line.name === 'TEL').map((line) => line.group);
    expect(groups[0]).toBe('item3');
    expect(readCard(text)?.fields).toEqual(read.fields);
  });

  it('writes a 4.0 card as 4.0, a birthday without a year included', () => {
    const original = card('FN:Ada').replace('VERSION:3.0', 'VERSION:4.0');
    const text = writeCard(
      {
        fields: {
          ...(readCard(original) as NonNullable<ReturnType<typeof readCard>>).fields,
          birthday: '--12-10',
        },
        starred: false,
        uid: 'x',
      },
      original,
    );

    expect(text).toContain('VERSION:4.0');
    expect(text).toContain('BDAY:--1210');
    expect(readCard(text)?.fields.birthday).toBe('--12-10');
  });

  it('that is hostile is refused or harmless', () => {
    expect(readCard(`BEGIN:VCARD\r\nFN:x\r\n${'A'.repeat(6 * 1024 * 1024)}`)).toBeUndefined();
    expect(readCard('not a card')).toBeUndefined();
    expect(readCard(card('X:y'))).toBeUndefined();
    const read = readCard(card('FN:a', 'NOTE:x\\nEND:VCARD\\nBEGIN:VCARD', 'EMAIL:not-an-address'));
    expect(read?.fields.emails).toEqual([]);
    const written = writeCard({ fields: read?.fields as never, starred: false, uid: 'u\r\nX:1' });
    expect(written.split('\r\n').filter((line) => line === 'END:VCARD')).toHaveLength(1);
    expect(written).not.toContain('\r\nX:1');
  });
});

async function setup() {
  const test = createDavTestApp();
  const connection = await test.connect();
  const book = `${test.server.addressBooks}contacts/`;
  test.server.put(book, { type: 'addressbook', displayName: 'Contacts' });
  const put = (name: string, text: string) =>
    test.server.put(`${book}${name}.vcf`, { body: new TextEncoder().encode(text) });
  put('grace', NEXTCLOUD);
  put('alan', ICLOUD);
  put(
    'group',
    card('UID:g', 'FN:Team', 'X-ADDRESSBOOKSERVER-KIND:group', 'X-ADDRESSBOOKSERVER-MEMBER:x'),
  );
  const list = async (query = '') =>
    (await (
      await test.asCore(`${contacts}${query}`, { permission: READ })
    ).json()) as ProviderEntityList;
  const text = (name: string) =>
    new TextDecoder().decode(test.server.resources.get(`${book}${name}.vcf`)?.body);
  return { ...test, connection, list, put, text, book };
}

describe('contacts of a server', () => {
  it('list every card but groups, each in its connection’s place', async () => {
    const test = await setup();

    const answer = await test.list();

    expect(answer.entities.map(({ data }) => (data as { fullName: string }).fullName)).toEqual([
      'Alan Turing',
      'Grace Hopper',
    ]);
    for (const entity of answer.entities) {
      expect(ContactSchema.parse(entity.data)).toEqual(entity.data);
      expect(entity.place).toBe(test.connection.id);
    }
    expect(answer.places).toEqual([
      {
        id: test.connection.id,
        name: 'Nextcloud',
        icon: '/icons/nextcloud.svg',
        writable: true,
        available: true,
      },
    ]);
    expect(answer.entities[1]?.data).toMatchObject({ favorite: true });
  });

  it('say which place didn’t answer, keeping its shares safe', async () => {
    const test = await setup();
    const { entities } = await test.list();
    test.server.state.offline = true;

    const answer = await test.list();
    const read = await test.asCore(providedPath(CONTACT, entities[0]?.id), { permission: READ });

    expect(answer.entities).toEqual([]);
    expect(answer.places?.[0]?.available).toBe(false);
    expect(read.status).toBe(502);
  });

  it('create a card never over another, then change it, loosing nothing', async () => {
    const test = await setup();

    const created = await test.asCore(contacts, {
      permission: WRITE,
      method: 'POST',
      body: {
        firstName: 'Ada',
        lastName: 'Lovelace',
        emails: [{ address: 'ada@example.com', type: 'work' }],
      },
    });

    expect(created.status).toBe(201);
    const { id } = (await created.json()) as ProviderEntity;
    const put = test.server.requests.filter(({ method }) => method === 'PUT').at(-1);
    expect(put?.headers['if-none-match']).toBe('*');
    expect(put?.body).toContain('FN:Ada Lovelace');

    const grace = (await test.list('?search=grace')).entities[0]?.id ?? '';
    const changed = await test.asCore(providedPath(CONTACT, grace), {
      permission: WRITE,
      method: 'PATCH',
      body: { company: 'Navy' },
    });
    expect(changed.status).toBe(200);
    expect(test.text('grace')).toContain('X-SOCIALPROFILE');
    expect(test.text('grace')).toContain('ORG:Navy');
    expect(
      test.server.requests.filter(({ method }) => method === 'PUT').at(-1)?.headers,
    ).toHaveProperty('if-match');
    expect(id).not.toBe(grace);
  });

  it('refuse to write over a card changed meanwhile', async () => {
    const test = await setup();
    const grace = (await test.list('?search=grace')).entities[0]?.id ?? '';
    // Someone else writes between the reading and the writing.
    test.server.state.refuseWrites = 412;

    const changed = await test.asCore(providedPath(CONTACT, grace), {
      permission: WRITE,
      method: 'PATCH',
      body: { company: 'Navy' },
    });

    expect(changed.status).toBe(409);
    expect(await changed.text()).toContain('changed on Nextcloud meanwhile');
  });

  it('star and delete, the star being its owner’s', async () => {
    const test = await setup();
    const alan = (await test.list('?search=alan')).entities[0]?.id ?? '';
    const star = (actorId: string) =>
      test.asCore(`${providedPath(CONTACT, alan)}/operations/star`, {
        permission: READ,
        method: 'POST',
        actorId,
        body: { favorite: true },
      });

    expect((await star(GRACE)).status).toBe(403);
    expect((await star(ADA)).status).toBe(204);
    expect(test.text('alan')).toContain('CATEGORIES:Starred');

    const deleted = await test.asCore(providedPath(CONTACT, alan), {
      permission: WRITE,
      method: 'DELETE',
    });
    expect(deleted.status).toBe(204);
    expect(test.server.resources.has(`${test.book}alan.vcf`)).toBe(false);
  });

  it('report what changed on the server without the bridge', async () => {
    const test = await setup();
    await test.list();
    test.put('new', card('UID:n', 'FN:New Person'));
    await test.core.clearChanges();

    await test.app.watch.run();

    expect(await test.core.changes()).toEqual([
      expect.objectContaining({ type: CONTACT, ownerId: ADA, change: 'updated' }),
    ]);
  });
});
