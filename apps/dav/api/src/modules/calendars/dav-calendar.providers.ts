import type { ProviderCall, Providers, TypeProvider } from '@ismou-workspace/app-server';
import {
  CALENDAR_TYPE_ID,
  type CalendarFields,
  CalendarInputSchema,
  CreateCalendarToolSchema,
} from '@ismou-workspace/calendar-contracts';
import type { ProviderEntity } from '@ismou-workspace/contracts';
import { HTTPException } from 'hono/http-exception';
import type { DavConnection } from '../connections/dav-connection.repository';
import { notFound } from '../connections/dav-errors';
import { answering, type DavSources } from '../connections/dav-sources';
import { parseInput } from '../providing/provider-input';
import type { DavRefRepository } from '../refs/dav-ref.repository';
import type { CalendarGateway, DavCalendar } from './calendar.gateway';

/** A new calendar proposes this colour. */
const NEW_CALENDAR_COLOR = 'lilac';

export interface DavCalendarProvidersOptions {
  sources: DavSources;
  calendars: CalendarGateway;
  refs: DavRefRepository;
}

/** Who emails an event's guests: a server that schedules does, nobody otherwise. */
export const invitesOf = (connection: DavConnection) =>
  connection.autoSchedule ? 'source' : 'none';

/**
 * The calendars of the account's connections, as `calendar.calendar`: created, renamed,
 * recoloured and deleted on the server. One the account may only read (a subscription, a
 * calendar shared so) says it isn't writable; the server's default one stays.
 */
export function createDavCalendarProviders({
  sources,
  calendars,
  refs,
}: DavCalendarProvidersOptions): Providers {
  function entityOf(connection: DavConnection, calendar: DavCalendar, id: string): ProviderEntity {
    const writable = connection.writable && calendar.writable;
    return {
      id,
      parentId: null,
      url: null,
      createdAt: null,
      updatedAt: null,
      place: connection.id,
      ...(!writable && { writable: false }),
      data: {
        name: calendar.name,
        color: calendar.color,
        invites: writable ? invitesOf(connection) : 'none',
      },
    };
  }

  const idsOf = (connection: DavConnection, found: readonly DavCalendar[]) =>
    refs.ensure(
      connection.id,
      found.map(({ url }) => ({ kind: 'calendar', href: url })),
    );

  /** What an id names; a 404 once the server has it no more. */
  async function find(ownerId: string, calendarId: string) {
    const ref = refs.find(calendarId);
    if (ref?.kind !== 'calendar') throw notFound();
    const connection = sources.connection(ownerId, ref.connectionId);
    const calendar = await answering(connection, async () =>
      (await calendars.list(connection)).find(({ url }) => url === ref.href),
    );
    if (!calendar) throw notFound();
    return { connection, calendar };
  }

  async function read({ ownerId }: ProviderCall, calendarId: string): Promise<ProviderEntity> {
    const { connection, calendar } = await find(ownerId, calendarId);
    return entityOf(connection, calendar, calendarId);
  }

  async function make(call: ProviderCall, fields: CalendarFields): Promise<ProviderEntity> {
    const connection = sources.placeFor(call);
    const url = await answering(connection, () => calendars.create(connection, fields));
    const [ref] = refs.ensure(connection.id, [{ kind: 'calendar', href: url }]);
    return read(call, ref?.id ?? '');
  }

  const provider: TypeProvider = {
    async list(call) {
      const { within } = call;
      if (within) {
        if (within.type !== CALENDAR_TYPE_ID) return [];
        const found = await read(call, within.id).catch((error: unknown) => {
          if (error instanceof HTTPException && error.status === 404) return undefined;
          throw error;
        });
        return found ? [found] : [];
      }
      return sources.gather(call, async (connection) => {
        const found = await answering(connection, () => calendars.list(connection));
        const ids = idsOf(connection, found);
        return found.map((calendar, index) => entityOf(connection, calendar, ids[index]?.id ?? ''));
      });
    },

    read,

    create: async (call, _parentId, input) =>
      make(call, await parseInput(CalendarInputSchema, input)),

    async update(call, calendarId, { input }) {
      if (!input) return read(call, calendarId);
      const fields = await parseInput(CalendarInputSchema, input);
      const { connection, calendar } = await find(call.ownerId, calendarId);
      sources.assertWritable(connection);
      if (!calendar.writable) {
        throw new HTTPException(403, { message: `“${calendar.name}” can only be read.` });
      }
      await answering(connection, () => calendars.update(connection, calendar.url, fields));
      return read(call, calendarId);
    },

    async delete({ ownerId }, calendarId) {
      const { connection, calendar } = await find(ownerId, calendarId);
      sources.assertWritable(connection);
      await answering(connection, async () => {
        if (calendar.url === (await calendars.defaultUrl(connection))) {
          throw new HTTPException(409, {
            message: `The main calendar of ${connection.name} can’t be deleted.`,
          });
        }
        await calendars.remove(connection, calendar.url);
      });
      refs.remove(connection.id, calendar.url);
    },

    tools: {
      async create(call, { input }) {
        const { name, color = NEW_CALENDAR_COLOR } = CreateCalendarToolSchema.parse(input);
        return { entity: await make(call, { name, color }) };
      },
    },

    active: sources.active,
    writable: sources.writable,
    places: (call) => sources.places(call),
  };

  return { [CALENDAR_TYPE_ID]: provider };
}
