import {
  APP_PROTOCOL_PATHS,
  CORE_API_PATHS,
  fillPath,
  type ProviderEntityList,
} from '@ismou-workspace/contracts';
import type { InvitationState, MailInvitation } from '@ismou-workspace/mail-contracts';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { ADA, createDavTestApp, GRACE, providedPath } from '../../support/dav-test-app';

const TYPE = 'mail.invitation';

const ics = (method: string | undefined, ...lines: string[]) =>
  [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Test//EN',
    ...(method ? [`METHOD:${method}`] : []),
    'BEGIN:VEVENT',
    'UID:party',
    'DTSTAMP:20260101T000000Z',
    'DTSTART:20260410T180000Z',
    'DTEND:20260410T200000Z',
    'ORGANIZER;CN=Boss:mailto:boss@example.com',
    'ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:ada@example.com',
    ...lines,
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n');

async function setup({
  held = ['SUMMARY:Party'],
  emailed = ['SUMMARY:Party as emailed'],
  from = 'boss@example.com',
}: {
  held?: string[] | null;
  emailed?: string[];
  from?: string;
} = {}) {
  const data: MailInvitation = {
    from,
    addresses: ['ada@example.com'],
    authenticated: true,
    autoFile: false,
  };
  const routes = new Hono()
    .get(CORE_API_PATHS.entityOperation, (context) => context.body(ics('REQUEST', ...emailed)))
    .get(CORE_API_PATHS.entity, (context) => context.json({ entity: { data } }));
  const test = createDavTestApp({ routes });
  await test.connect();
  const home = `${test.server.calendars}personal/`;
  test.server.put(home, { type: 'calendar', displayName: 'Personal', components: ['VEVENT'] });
  if (held) {
    test.server.put(`${home}party.ics`, {
      body: new TextEncoder().encode(ics(undefined, ...held)),
    });
  }

  const act = async (action: string, ownerId = ADA) =>
    test.app.request(fillPath(APP_PROTOCOL_PATHS.handledAction, { type: TYPE, action }), {
      method: 'POST',
      headers: {
        authorization: `Bearer ${await test.core.handlerToken({ subject: ownerId, callerAppId: 'mail' })}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        entity: { type: TYPE, providerId: 'mail', ownerId, id: 'email', via: null },
        kind: 'invitation',
        grant: { accessToken: 'grant', expiresAt: new Date(Date.now() + 60_000).toISOString() },
      }),
    });
  const state = async (action: string) => (await (await act(action)).json()) as InvitationState;
  const text = () => new TextDecoder().decode(test.server.resources.get(`${home}party.ics`)?.body);
  return { ...test, act, state, text };
}

describe('invitations in email, on a server', () => {
  it('shows the event the server holds of the UID', async () => {
    const test = await setup();
    expect(await test.state('look')).toMatchObject({
      known: true,
      status: 'new',
      title: 'Party',
      organizer: 'Boss',
      answer: 'needs-action',
      warning: null,
    });
    expect(test.server.requests.filter(({ method }) => method === 'PUT')).toEqual([]);
  });

  it('answers on the server, keeping the organizer’s count', async () => {
    const test = await setup({
      held: ['SUMMARY:Party', 'SEQUENCE:3'],
      emailed: ['SUMMARY:Party', 'SEQUENCE:3'],
    });
    expect(await test.state('accept')).toMatchObject({ answer: 'accepted', status: 'current' });
    expect(test.text()).toContain('SEQUENCE:3');
    expect(test.text()).toMatch(/PARTSTAT=ACCEPTED[^\r]*:mailto:ada@example.com/);
  });

  it('answers one occurrence of a series, on a component of its own', async () => {
    const test = await setup({
      held: ['SUMMARY:Party', 'RRULE:FREQ=WEEKLY'],
      emailed: ['SUMMARY:Party', 'RECURRENCE-ID:20260417T180000Z'],
    });
    expect((await test.act('decline')).status).toBe(200);
    const [, series, occurrence] = test.text().split('BEGIN:VEVENT');
    expect(series).toContain('PARTSTAT=NEEDS-ACTION');
    expect(occurrence).toContain('RECURRENCE-ID');
    expect(occurrence).toMatch(/PARTSTAT=DECLINED[^\r]*:mailto:ada@example.com/);
    expect(occurrence).toContain('ORGANIZER;CN=Boss');
  });

  it('refuses a replaced invitation and a wrong sender', async () => {
    const replaced = await setup({ held: ['SUMMARY:Party', 'SEQUENCE:2'] });
    expect(await replaced.state('look')).toMatchObject({ status: 'outdated' });
    expect((await replaced.act('accept')).status).toBe(409);

    const forged = await setup({ from: 'eve@example.com' });
    expect(await forged.state('look')).toMatchObject({ warning: 'sender' });
    expect((await forged.act('accept')).status).toBe(409);
  });

  it('says when no server has it, and shows nothing without one', async () => {
    const test = await setup({ held: null });
    expect(await test.state('look')).toMatchObject({ known: false, status: 'new' });
    expect((await test.act('accept')).status).toBe(409);
    expect(await (await test.act('look', GRACE)).json()).toMatchObject({ status: 'unreadable' });
  });
});

describe('who emails an event’s guests', () => {
  it.each([
    ['a scheduling server', { kind: 'nextcloud' }, 'source'],
    ['iCloud', { kind: 'icloud' }, 'source'],
    ['another server that schedules', { kind: 'plain', autoSchedule: true }, 'source'],
    ['one that doesn’t', { kind: 'plain' }, 'none'],
  ] as const)('%s', async (_, server, invites) => {
    const test = createDavTestApp({ server });
    await test.connect();
    test.server.put(`${test.server.calendars}personal/`, {
      type: 'calendar',
      components: ['VEVENT'],
    });
    const response = await test.asCore(providedPath('calendar.calendar'), {
      permission: 'calendar.calendar:read',
    });
    const { entities } = (await response.json()) as ProviderEntityList;
    expect(entities[0]?.data).toMatchObject({ invites });
  });
});
