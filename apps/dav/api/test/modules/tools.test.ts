import type { ProviderEntity, ProviderEntityList, ToolResult } from '@ismou-workspace/contracts';
import { describe, expect, it } from 'vitest';
import { createDavTestApp, providedPath } from '../support/dav-test-app';

const CONTACT = 'contacts.contact';
const CALENDAR = 'calendar.calendar';
const EVENT = 'calendar.event';
const ITEM = 'drive.item';

const ics = (uid: string, extra: string[] = []) =>
  [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    'SUMMARY:Lunch',
    'DTSTART:20260402T120000Z',
    'DTEND:20260402T130000Z',
    ...extra,
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n');

const RANGE = 'from=2026-04-01T00:00:00Z&to=2026-05-01T00:00:00Z';

async function setup({ writable = true } = {}) {
  const test = createDavTestApp();
  const connection = await test.connect({ writable: true });
  const bytes = (text: string) => new TextEncoder().encode(text);
  const home = `${test.server.calendars}personal/`;
  test.server.put(home, { type: 'calendar', displayName: 'Personal', components: ['VEVENT'] });
  test.server.put(`${home}lunch.ics`, { body: bytes(ics('lunch')) });
  test.server.put(`${home}party.ics`, {
    body: bytes(
      ics('party', [
        'ORGANIZER:mailto:boss@example.com',
        'ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:ada@example.com',
        'ATTENDEE;PARTSTAT=ACCEPTED:mailto:grace@example.com',
      ]),
    ),
  });
  const book = `${test.server.addressBooks}contacts/`;
  test.server.put(book, { type: 'addressbook' });
  test.server.put(`${book}grace.vcf`, {
    body: bytes('BEGIN:VCARD\r\nVERSION:3.0\r\nUID:g\r\nFN:Grace\r\nEND:VCARD\r\n'),
  });
  const files = test.server.files as string;
  test.server.put(`${files}Work/`);
  test.server.put(`${files}a.txt`, { body: bytes('a'), contentType: 'text/plain' });
  if (!writable) test.app.connectionService.setWritable(connection.accountId, connection.id, false);

  const list = async (type: string, query = '') =>
    (
      (await (
        await test.asCore(`${providedPath(type)}${query}`, {
          permission: `${type}:read` as never,
        })
      ).json()) as ProviderEntityList
    ).entities;
  const idOf = async (type: string, name: string, query = '') => {
    const found = (await list(type, query)).find((entity) => {
      const data = entity.data as { name?: string; title?: string; fullName?: string };
      return (data.name ?? data.title ?? data.fullName) === name;
    });
    return found?.id as string;
  };
  const run = async (type: string, tool: string, call: object) => {
    const response = await test.asCore(`${providedPath(type)}/tools/${tool}`, {
      // Marking a favourite is the one tool needing no more than reading.
      permission: `${type}:${tool === 'favorite' ? 'read' : 'write'}` as never,
      method: 'POST',
      body: { input: {}, ...call },
    });
    const body = (await response.json()) as ToolResult & {
      error?: { needs?: string; message: string };
    };
    return { status: response.status, body };
  };
  /** Runs the call a result gives to take itself back. */
  const undo = async (type: string, result: ToolResult, confirmed?: true) => {
    const { tool, ...call } = result.undo as { tool: string };
    return run(type, tool, { ...call, ...(confirmed && { confirmed }) });
  };
  const ids = {
    contact: await idOf(CONTACT, 'Grace'),
    calendar: await idOf(CALENDAR, 'Personal'),
    lunch: await idOf(EVENT, 'Lunch', `?${RANGE}`),
    party: (await list(EVENT, `?with=grace@example.com`))[0]?.id as string,
    folder: await idOf(ITEM, 'Work'),
    file: await idOf(ITEM, 'a.txt'),
  };
  return { ...test, connection, list, idOf, run, undo, ids, home };
}

describe('the tools', () => {
  it('add, change and favourite contacts, taking each back', async () => {
    const test = await setup();

    const added = await test.run(CONTACT, 'add', { input: { firstName: 'Ada' } });
    expect(added.status).toBe(200);
    expect((await test.undo(CONTACT, added.body, true)).status).toBe(200);
    expect(await test.list(CONTACT)).toHaveLength(1);

    const changed = await test.run(CONTACT, 'change', {
      entity: test.ids.contact,
      input: { company: 'Navy' },
    });
    await test.undo(CONTACT, changed.body);
    expect((await test.list(CONTACT))[0]?.data).toMatchObject({ company: null });

    const starred = await test.run(CONTACT, 'favorite', {
      entity: test.ids.contact,
      input: { favorite: true },
    });
    await test.undo(CONTACT, starred.body);
    expect((await test.list(CONTACT))[0]?.data).toMatchObject({ favorite: false });

    const removed = await test.run(CONTACT, 'remove', { entity: test.ids.contact });
    expect(removed.body.error?.needs).toBe('destroy');
  });

  it('make calendars and events, taking them back', async () => {
    const test = await setup();

    const calendar = await test.run(CALENDAR, 'create', { input: { name: 'Work' } });
    expect(calendar.body.entity?.data).toMatchObject({ color: 'lilac' });

    const scheduled = await test.run(EVENT, 'schedule', {
      parent: test.ids.calendar,
      input: {
        title: 'Tea',
        start: '2026-04-03T15:00:00Z',
        end: '2026-04-03T16:00:00Z',
        timeZone: 'UTC',
      },
    });
    expect(scheduled.status).toBe(200);
    await test.undo(EVENT, scheduled.body);
    expect(await test.idOf(EVENT, 'Tea', `?${RANGE}`)).toBeUndefined();

    const moved = await test.run(EVENT, 'reschedule', {
      entity: test.ids.lunch,
      input: {
        start: '2026-04-04T12:00:00Z',
        end: '2026-04-04T13:00:00Z',
        timeZone: 'UTC',
      },
    });
    expect(moved.body.entity?.data).toMatchObject({ start: '2026-04-04T12:00:00.000Z' });
    await test.undo(EVENT, moved.body);

    const cancelled = await test.run(EVENT, 'cancel', { entity: test.ids.lunch });
    expect(cancelled.status).toBe(200);
    await test.undo(EVENT, cancelled.body);
    expect(await test.idOf(EVENT, 'Lunch', `?${RANGE}`)).toBeDefined();
  });

  it('never write to guests, or answer for the person, without a question', async () => {
    const test = await setup();

    const scheduled = await test.run(EVENT, 'schedule', {
      input: {
        title: 'Tea',
        start: '2026-04-03T15:00:00Z',
        end: '2026-04-03T16:00:00Z',
        timeZone: 'UTC',
        guests: [{ name: null, address: 'g@example.com' }],
      },
    });
    expect(scheduled.body.error?.needs).toBe('invite');
    const cancel = await test.run(EVENT, 'edit', {
      entity: test.ids.party,
      input: { title: 'x' },
    });
    expect(cancel.body.error?.needs).toBe('invite');
    const answer = { entity: test.ids.party, input: { answer: 'accepted' } };
    expect((await test.run(EVENT, 'respond', answer)).body.error?.needs).toBe('send');
    expect(test.server.log().filter((line) => line.startsWith('PUT'))).toEqual([]);
    expect((await test.run(EVENT, 'respond', { ...answer, confirmed: true })).status).toBe(200);
  });

  it('move files and folders, taking it back', async () => {
    const test = await setup();

    const gathered = await test.run(ITEM, 'gather', {
      input: { name: 'All', items: [test.ids.file, test.ids.folder] },
    });
    expect(gathered.status).toBe(200);
    expect((await test.undo(ITEM, gathered.body)).status).toBe(200);
    expect(await test.idOf(ITEM, 'All')).toBeUndefined();
    expect(await test.idOf(ITEM, 'a.txt')).toBe(test.ids.file);

    const renamed = await test.run(ITEM, 'rename', {
      entity: test.ids.file,
      input: { name: 'b.txt' },
    });
    await test.undo(ITEM, renamed.body);
    const trashed = await test.run(ITEM, 'trash', { entity: test.ids.file });
    expect((await test.undo(ITEM, trashed.body)).status).toBe(200);
    expect(await test.idOf(ITEM, 'a.txt')).toBe(test.ids.file);
    expect((await test.run(ITEM, 'delete', { entity: test.ids.file })).status).toBe(409);
  });
});

describe('a read-only connection', () => {
  it('refuses every write, operation and tool, asking its server nothing but to read', async () => {
    const test = await setup({ writable: false });
    const before = test.server.requests.length;
    const { contact, calendar, lunch, party, folder, file } = test.ids;
    const times = { start: '2026-04-03T15:00:00Z', end: '2026-04-03T16:00:00Z', timeZone: 'UTC' };
    const event = { title: 'x', ...times };
    const write = (type: string, path: string, method: string, body?: unknown) =>
      test.asCore(path, {
        permission: `${type}:write` as never,
        method,
        ...(body !== undefined && { body }),
      });
    const at = (type: string, id: string, operation?: string) =>
      `${providedPath(type, id)}${operation ? `/operations/${operation}` : ''}`;

    const responses = await Promise.all([
      write(CONTACT, providedPath(CONTACT), 'POST', { firstName: 'Ada' }),
      write(CONTACT, at(CONTACT, contact), 'PATCH', { company: 'x' }),
      write(CONTACT, at(CONTACT, contact), 'DELETE'),
      write(CONTACT, at(CONTACT, contact, 'star'), 'POST', { favorite: true }),
      write(CALENDAR, providedPath(CALENDAR), 'POST', { name: 'x', color: 'blue' }),
      write(CALENDAR, at(CALENDAR, calendar), 'PATCH', { name: 'x', color: 'blue' }),
      write(CALENDAR, at(CALENDAR, calendar), 'DELETE'),
      write(EVENT, `${providedPath(EVENT)}?parent=${calendar}`, 'POST', event),
      write(EVENT, at(EVENT, lunch), 'PATCH', event),
      write(EVENT, at(EVENT, lunch), 'DELETE'),
      write(EVENT, at(EVENT, lunch, 'trash'), 'POST'),
      write(EVENT, at(EVENT, lunch, 'restore'), 'POST'),
      write(EVENT, at(EVENT, lunch, 'delete-occurrence'), 'POST', { start: times.start }),
      write(EVENT, at(EVENT, party, 'respond'), 'POST', { answer: 'accepted' }),
      write(ITEM, providedPath(ITEM), 'POST', { name: 'x' }),
      write(ITEM, at(ITEM, file), 'PATCH', { name: 'x' }),
      write(ITEM, at(ITEM, file), 'DELETE'),
      write(ITEM, at(ITEM, file, 'trash'), 'POST'),
      write(ITEM, at(ITEM, file, 'copy'), 'POST', { parentId: folder }),
    ]);
    const tools = await Promise.all([
      test.run(CONTACT, 'add', { input: { firstName: 'Ada' } }),
      test.run(CONTACT, 'change', { entity: contact, input: { company: 'x' } }),
      test.run(CONTACT, 'favorite', { entity: contact, input: { favorite: true } }),
      test.run(CONTACT, 'remove', { entity: contact, confirmed: true }),
      test.run(CALENDAR, 'create', { input: { name: 'x' } }),
      test.run(EVENT, 'schedule', { parent: calendar, input: event }),
      test.run(EVENT, 'reschedule', { entity: lunch, input: times }),
      test.run(EVENT, 'edit', { entity: lunch, input: { title: 'x' } }),
      test.run(EVENT, 'cancel', { entity: lunch, confirmed: true }),
      test.run(EVENT, 'respond', { entity: party, input: { answer: 'declined' }, confirmed: true }),
      test.run(ITEM, 'create_folder', { input: { name: 'x' } }),
      test.run(ITEM, 'rename', { entity: file, input: { name: 'x' } }),
      test.run(ITEM, 'copy', { entity: file, input: { folder } }),
      test.run(ITEM, 'trash', { entity: file }),
      test.run(ITEM, 'gather', { input: { name: 'x', items: [file] } }),
      test.run(ITEM, 'place', { input: { placements: [{ item: file, folder }] } }),
    ]);

    // Without anything that takes writes, a creation at the top has nowhere to go: a 409.
    expect(new Set(responses.map(({ status }) => status))).toEqual(new Set([403, 409]));
    expect(new Set(tools.map(({ status }) => status))).toEqual(new Set([403, 409]));
    for (const { status, body } of tools) {
      if (status === 403) expect(body.error?.message).toBe('Nextcloud is read-only.');
    }
    const made = test.server.requests.slice(before).map(({ method }) => method);
    expect([...new Set(made)].sort()).toEqual(
      expect.not.arrayContaining([
        'PUT',
        'DELETE',
        'MOVE',
        'COPY',
        'MKCOL',
        'MKCALENDAR',
        'PROPPATCH',
      ]),
    );
    expect(made.every((method) => ['PROPFIND', 'REPORT', 'SEARCH', 'GET'].includes(method))).toBe(
      true,
    );
    const answered = (await responses[1]?.json()) as { error: { message: string } };
    expect(answered.error.message).toBe('Nextcloud is read-only.');
    const listed = (await test.list(CONTACT)) as ProviderEntity[];
    expect(listed[0]?.writable).toBe(false);
  });
});
