import { CalendarEventSchema } from '@ismou-workspace/calendar-contracts';
import type { ProviderEntity, ProviderEntityList } from '@ismou-workspace/contracts';
import { describe, expect, it } from 'vitest';
import { readObject } from '../../../src/modules/events/ical.mapper';
import { createDavTestApp, GRACE, providedPath } from '../../support/dav-test-app';

const EVENT = 'calendar.event';
const CALENDAR = 'calendar.calendar';
const events = providedPath(EVENT);
const calendars = providedPath(CALENDAR);
const READ = 'calendar.event:read';
const WRITE = 'calendar.event:write';
const RANGE = new URLSearchParams({ from: '2026-03-01T00:00:00Z', to: '2026-05-01T00:00:00Z' });

const ics = (...vevent: string[]) =>
  ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Test//EN', ...vevent, 'END:VCALENDAR', ''].join(
    '\r\n',
  );
const vevent = (...lines: string[]) => [
  'BEGIN:VEVENT',
  'DTSTAMP:20260101T000000Z',
  ...lines,
  'END:VEVENT',
];

const WEEKLY = ics(
  ...vevent(
    'UID:weekly',
    'SUMMARY:Standup',
    'DTSTART;TZID=Europe/Paris:20260323T090000',
    'DTEND;TZID=Europe/Paris:20260323T091500',
    'RRULE:FREQ=WEEKLY',
    'X-APPLE-NOTE:kept',
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    'TRIGGER:-PT5M',
    'END:VALARM',
  ),
);
const UNSAYABLE = ics(
  ...vevent(
    'UID:last-weekday',
    'SUMMARY:Payday',
    'DTSTART;TZID=Europe/Paris:20260331T100000',
    'DTEND;TZID=Europe/Paris:20260331T110000',
    'RRULE:FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1',
  ),
);
const INVITED = ics(
  ...vevent(
    'UID:party',
    'SUMMARY:Party',
    'DTSTART:20260410T180000Z',
    'DTEND:20260410T200000Z',
    'ORGANIZER;CN=Boss:mailto:boss@example.com',
    'ATTENDEE;PARTSTAT=ACCEPTED:mailto:boss@example.com',
    'ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:ada@example.com',
    'ATTENDEE;CN=Grace;PARTSTAT=DECLINED:mailto:grace@example.com',
  ),
);
const ALL_DAY = ics(
  ...vevent(
    'UID:holiday',
    'SUMMARY:Holiday',
    'DTSTART;VALUE=DATE:20260328',
    'DTEND;VALUE=DATE:20260331',
  ),
);
const WINDOWS = ics(
  ...vevent(
    'UID:outlook',
    'SUMMARY:Outlook',
    'DTSTART;TZID=Romance Standard Time:20260402T140000',
    'DTEND;TZID=Romance Standard Time:20260402T150000',
  ),
);

async function setup(objects: Record<string, string> = {}) {
  const test = createDavTestApp();
  const connection = await test.connect();
  const home = `${test.server.calendars}personal/`;
  test.server.put(home, {
    type: 'calendar',
    displayName: 'Personal',
    color: '#FF2968FF',
    components: ['VEVENT'],
  });
  test.server.put(`${test.server.calendars}tasks/`, {
    type: 'calendar',
    components: ['VTODO'],
  });
  for (const [name, text] of Object.entries(objects)) {
    test.server.put(`${home}${name}.ics`, { body: new TextEncoder().encode(text) });
  }
  const get = async (path: string, permission = READ, actorId?: string) =>
    test.asCore(path, { permission: permission as never, ...(actorId && { actorId }) });
  const list = async (query = `?${RANGE}`) =>
    ((await (await get(`${events}${query}`)).json()) as ProviderEntityList).entities;
  const calendarId = (
    (await (await get(calendars, 'calendar.calendar:read')).json()) as ProviderEntityList
  ).entities[0]?.id as string;
  const text = (name: string) =>
    new TextDecoder().decode(test.server.resources.get(`${home}${name}.ics`)?.body);
  const byTitle = async (title: string) =>
    (await list()).filter((event) => (event.data as { title: string }).title === title);
  const operation = (id: string, name: string, body: object = {}) =>
    test.asCore(`${providedPath(EVENT, id)}/operations/${name}`, {
      permission: WRITE,
      method: 'POST',
      body,
    });
  return { ...test, connection, list, byTitle, calendarId, text, operation, home };
}

const data = (event: ProviderEntity | undefined) => event?.data as Record<string, unknown>;

describe('calendars of a server', () => {
  it('are those that hold events, coloured by the nearest tint', async () => {
    const test = await setup();

    const answer = (await (
      await test.asCore(calendars, { permission: 'calendar.calendar:read' })
    ).json()) as ProviderEntityList;

    expect(answer.entities.map(({ data }) => data)).toEqual([
      { name: 'Personal', color: 'coral', invites: 'source' },
    ]);
  });

  it('are made, renamed and deleted on the server, but not the default one', async () => {
    const test = await setup();
    const make = await test.asCore(calendars, {
      permission: 'calendar.calendar:write',
      method: 'POST',
      body: { name: 'Climbing & co', color: 'mint' },
    });
    expect(make.status).toBe(201);
    const made = (await make.json()) as ProviderEntity;
    expect(data(made)).toMatchObject({ name: 'Climbing & co', color: 'mint' });

    const renamed = await test.asCore(providedPath(CALENDAR, made.id), {
      permission: 'calendar.calendar:write',
      method: 'PATCH',
      body: { name: 'Bouldering', color: 'blue' },
    });
    expect(data((await renamed.json()) as ProviderEntity)).toMatchObject({ name: 'Bouldering' });

    const remove = (id: string) =>
      test.asCore(providedPath(CALENDAR, id), {
        permission: 'calendar.calendar:write',
        method: 'DELETE',
      });
    expect((await remove(made.id)).status).toBe(204);
    expect((await remove(test.calendarId)).status).toBe(409);
  });
});

describe('events of a server', () => {
  it('are read alike whatever the zone, all-day ones across daylight saving', async () => {
    const test = await setup({ weekly: WEEKLY, holiday: ALL_DAY, outlook: WINDOWS });

    const found = await test.list();

    const weekly = found.find((event) => data(event).title === 'Standup');
    expect(data(weekly)).toMatchObject({
      timeZone: 'Europe/Paris',
      recurrence: { frequency: 'weekly' },
      start: '2026-03-23T08:00:00.000Z',
    });
    // Nine in Paris stays nine across the clock change.
    expect((data(weekly).occurrences as string[]).slice(0, 2)).toEqual([
      '2026-03-23T08:00:00.000Z',
      '2026-03-30T07:00:00.000Z',
    ]);
    expect(data(found.find((event) => data(event).title === 'Holiday'))).toMatchObject({
      allDay: true,
    });
    expect(data(found.find((event) => data(event).title === 'Outlook')).start).toBe(
      '2026-04-02T12:00:00.000Z',
    );
    for (const event of found) expect(CalendarEventSchema.parse(event.data)).toBeDefined();
  });

  it('give the occurrences of a rule the platform can’t say, and keep the series', async () => {
    const test = await setup({ payday: UNSAYABLE });

    const found = await test.list();

    expect(found.map((event) => data(event).start)).toEqual([
      '2026-03-31T08:00:00.000Z',
      '2026-04-30T08:00:00.000Z',
    ]);
    expect(data(found[1])).toMatchObject({
      recurrence: null,
      series: { start: '2026-04-30T08:00:00.000Z' },
    });

    const one = found[1] as ProviderEntity;
    const changed = await test.asCore(providedPath(EVENT, one.id), {
      permission: WRITE,
      method: 'PATCH',
      body: {
        title: 'Early pay',
        start: '2026-04-29T08:00:00Z',
        end: '2026-04-29T09:00:00Z',
        timeZone: 'Europe/Paris',
      },
    });
    expect(changed.status).toBe(200);
    expect(test.text('payday')).toContain('RRULE:FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1');
    expect(test.text('payday')).toContain('SUMMARY:Early pay');

    const series = one.id.split('~')[0] as string;
    const whole = await test.asCore(providedPath(EVENT, series), {
      permission: WRITE,
      method: 'PATCH',
      body: {
        title: 'x',
        start: '2026-03-31T08:00:00Z',
        end: '2026-03-31T09:00:00Z',
        timeZone: 'Europe/Paris',
      },
    });
    expect(whole.status).toBe(409);
    expect(await whole.text()).toContain('This series can only be changed on Nextcloud.');
  });

  it('remove, change and put back occurrences, keeping alarms and unknown properties', async () => {
    const test = await setup({ weekly: WEEKLY });
    const [series] = await test.byTitle('Standup');
    const id = series?.id as string;
    const second = '2026-03-30T07:00:00.000Z';

    expect((await test.operation(id, 'delete-occurrence', { start: second })).status).toBe(204);
    expect(test.text('weekly')).toContain('EXDATE');
    expect((data((await test.list())[0]).occurrences as string[])[1]).toBe(
      '2026-04-06T07:00:00.000Z',
    );
    expect(test.text('weekly')).toContain('BEGIN:VALARM');
    expect(test.text('weekly')).toContain('X-APPLE-NOTE:kept');

    expect((await test.operation(id, 'restore-occurrence', { start: second })).status).toBe(204);
    expect(test.text('weekly')).not.toContain('EXDATE');

    const changed = await test.operation(id, 'update-occurrence', {
      start: second,
      event: {
        title: 'Retro',
        start: '2026-03-30T12:00:00Z',
        end: '2026-03-30T13:00:00Z',
        timeZone: 'Europe/Paris',
      },
    });
    expect(changed.status).toBe(200);
    expect(data((await changed.json()) as ProviderEntity)).toMatchObject({
      title: 'Retro',
      series: { id, start: second },
    });
    const listed = await test.list();
    expect(listed.map((event) => data(event).title)).toEqual(['Standup', 'Retro']);
    expect(data(listed[0]).exceptions).toContain(second);
    expect((await test.operation(id, 'restore-occurrence', { start: second })).status).toBe(204);
    expect((await test.list()).map((event) => data(event).title)).toEqual(['Standup']);
    const wrong = await test.operation(id, 'delete-occurrence', { start: '2026-04-01T00:00:00Z' });
    expect(wrong.status).toBe(400);
  });

  it('say who invited, and answer by the attendee line, the server telling the organizer', async () => {
    const test = await setup({ party: INVITED });
    const [party] = await test.byTitle('Party');
    expect(data(party)).toMatchObject({
      organizer: { name: 'Boss', address: 'boss@example.com' },
      answer: 'needs-action',
      guests: [
        { address: 'boss@example.com', answer: 'accepted' },
        { name: 'Grace', address: 'grace@example.com', answer: 'declined' },
      ],
    });

    const response = await test.operation(party?.id as string, 'respond', { answer: 'accepted' });

    expect(response.status).toBe(200);
    expect(data((await response.json()) as ProviderEntity).answer).toBe('accepted');
    expect(test.text('party')).toContain('ORGANIZER;CN=Boss:mailto:boss@example.com');
    expect(test.text('party')).toMatch(/PARTSTAT=ACCEPTED[^\r]*:mailto:ada@example.com/);
    const grace = (
      await test.asCore(`${providedPath(EVENT, party?.id)}/operations/respond`, {
        permission: WRITE,
        method: 'POST',
        actorId: GRACE,
        body: { answer: 'declined' },
      })
    ).status;
    expect(grace).toBe(403);
  });

  it('are created with guests the server invites, changed by etag, and brought back', async () => {
    const test = await setup();
    const created = await test.asCore(`${events}?parent=${test.calendarId}`, {
      permission: WRITE,
      method: 'POST',
      body: {
        title: 'Climbing',
        start: '2026-04-02T16:00:00Z',
        end: '2026-04-02T18:00:00Z',
        timeZone: 'Europe/Paris',
        guests: [{ name: 'Grace', address: 'grace@example.com' }],
      },
    });
    expect(created.status).toBe(201);
    const event = (await created.json()) as ProviderEntity;
    const put = test.server.requests.filter(({ method }) => method === 'PUT').at(-1);
    expect(put?.headers['if-none-match']).toBe('*');
    expect(put?.body).toContain('ORGANIZER:mailto:ada@example.com');
    expect(put?.body).toContain('mailto:grace@example.com');

    expect((await test.operation(event.id, 'trash')).status).toBe(204);
    expect(await test.list()).toEqual([]);
    expect((await test.operation(event.id, 'restore')).status).toBe(204);
    expect((await test.list()).map((found) => found.id)).toEqual([event.id]);
    expect((await test.operation(event.id, 'restore')).status).toBe(409);
  });

  it('move to another calendar, keeping their id', async () => {
    const test = await setup({ holiday: ALL_DAY });
    const make = await test.asCore(calendars, {
      permission: 'calendar.calendar:write',
      method: 'POST',
      body: { name: 'Work', color: 'blue' },
    });
    const work = ((await make.json()) as ProviderEntity).id;
    const [holiday] = await test.list();

    const moved = await test.asCore(`${providedPath(EVENT, holiday?.id)}?parent=${work}`, {
      permission: WRITE,
      method: 'PATCH',
    });

    expect(moved.status).toBe(200);
    expect(await moved.json()).toMatchObject({ id: holiday?.id, parentId: work });
    expect(test.server.log().some((line) => line.startsWith('MOVE '))).toBe(true);
  });

  it('are found by words and by people, at any date', async () => {
    const test = await setup({ party: INVITED, weekly: WEEKLY });

    expect((await test.list('?search=stand')).map((e) => data(e).title)).toEqual(['Standup']);
    expect((await test.list('?with=grace@example.com')).map((e) => data(e).title)).toEqual([
      'Party',
    ]);
  });

  it('come from 5,000 objects', async () => {
    const objects = Object.fromEntries(
      Array.from({ length: 5000 }, (_, number) => [
        `e${number}`,
        ics(
          ...vevent(
            `UID:e${number}`,
            `SUMMARY:Event ${number}`,
            'DTSTART:20260402T100000Z',
            'DTEND:20260402T110000Z',
          ),
        ),
      ]),
    );
    const test = await setup(objects);

    expect(await test.list('?search=event')).toHaveLength(200);
  }, 60_000);
});

describe('hostile objects', () => {
  it('are left out, without harm', () => {
    expect(readObject('garbage', 'UTC')).toBeUndefined();
    expect(readObject(ics(...vevent('SUMMARY:no uid')), 'UTC')).toBeUndefined();
    expect(readObject(`${'BEGIN:VEVENT\r\n'.repeat(30_000)}`, 'UTC')).toBeUndefined();
    expect(
      readObject(ics(...vevent('UID:x', 'DTSTART:99999999T000000Z')), 'UTC')?.master,
    ).toBeUndefined();
  });

  it('with rules that never end are expanded to a bound', async () => {
    const test = await setup({
      loop: ics(
        ...vevent(
          'UID:loop',
          'SUMMARY:Loop',
          'DTSTART:20260301T000000Z',
          'DTEND:20260301T010000Z',
          'RRULE:FREQ=SECONDLY',
        ),
        ...vevent(
          'UID:never',
          'SUMMARY:Never',
          'DTSTART:20260301T000000Z',
          'RRULE:FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30',
        ),
      ),
    });

    expect((await test.list()).length).toBeLessThanOrEqual(1000);
  });
});
