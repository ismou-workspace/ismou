import { randomUUID } from 'node:crypto';
import type { InstantRange } from '@ismou-workspace/calendar-contracts';
import type { DavCalendar } from '../calendars/calendar.gateway';
import type { DavConnection } from '../connections/dav-connection.repository';
import type { DavConnectionService } from '../connections/dav-connection.service';
import { textOf } from '../connections/dav-props';
import { xmlDocument } from '../connections/dav-xml';
import type { CollectionCache, CollectionRequest } from '../sync/collection-cache';
import type { CollectionWatch } from '../sync/collection-watch.job';
import { type EventObject, readObject } from './ical.mapper';

/* The objects of calendars, read through the cache, written with their etags. */

export interface CalendarObject {
  href: string;
  etag: string;
  object: EventObject;
}

const CALENDAR_TYPE = 'text/calendar; charset=utf-8';

const stamp = (date: Date) => date.toISOString().replace(/[-:]|\.\d{3}/g, '');

export interface EventGatewayOptions {
  connections: DavConnectionService;
  cache: CollectionCache;
  watch: CollectionWatch;
  /** Told which objects changed elsewhere. */
  changedElsewhere: (connection: DavConnection, hrefs: readonly string[]) => void;
}

export function createEventGateway({
  connections,
  cache,
  watch,
  changedElsewhere,
}: EventGatewayOptions) {
  const keyOf = (connection: DavConnection, calendar: string) => `${connection.id} ${calendar}`;
  const calendarOf = (href: string) => new URL('.', href).href;

  /** Where its times are meant when an object doesn't say. */
  const zoneOf = (connection: DavConnection, calendar: DavCalendar) =>
    calendar.timeZone ?? connection.timeZone ?? 'UTC';

  function request(
    connection: DavConnection,
    calendar: DavCalendar,
  ): CollectionRequest<EventObject> {
    return {
      key: keyOf(connection, calendar.url),
      client: connections.client(connection),
      url: calendar.url,
      kind: 'calendar',
      parse: (text) => readObject(text, zoneOf(connection, calendar)),
    };
  }

  /** Every object of the calendar, watched for a while. */
  async function all(connection: DavConnection, calendar: DavCalendar): Promise<CalendarObject[]> {
    const { objects } = await cache.get(request(connection, calendar));
    watch.note(keyOf(connection, calendar.url), {
      request: () => request(connection, calendar),
      report: (hrefs) => changedElsewhere(connection, hrefs),
    });
    return [...objects].map(([href, { etag, value }]) => ({ href, etag, object: value }));
  }

  return {
    all,

    /** The objects with something in the range: all of them when they are in memory already. */
    async between(
      connection: DavConnection,
      calendar: DavCalendar,
      { from, to }: InstantRange,
    ): Promise<CalendarObject[]> {
      if (cache.has(keyOf(connection, calendar.url))) return all(connection, calendar);
      const body = xmlDocument(
        'c:calendar-query',
        `<d:prop><d:getetag/><c:calendar-data/></d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"><c:time-range start="${stamp(from)}" end="${stamp(to)}"/></c:comp-filter></c:comp-filter></c:filter>`,
      );
      const { entries } = await connections
        .client(connection)
        .multistatus(calendar.url, 'REPORT', body, { depth: '1' });
      return entries.flatMap((entry) => {
        const data = textOf(entry.props.calendarData);
        const object = data ? readObject(data, zoneOf(connection, calendar)) : undefined;
        return object
          ? [{ href: entry.href, etag: textOf(entry.props.getetag) ?? '', object }]
          : [];
      });
    },

    /** One object, `undefined` when the server has it no more. */
    async get(connection: DavConnection, calendar: DavCalendar, href: string) {
      return (await all(connection, calendar)).find((found) => found.href === href);
    },

    /** A new object, never over another: its address. */
    async create(connection: DavConnection, calendar: string, text: (uid: string) => string) {
      const uid = randomUUID();
      const href = new URL(`${uid}.ics`, calendar).href;
      await this.put(connection, href, text(uid), undefined);
      return href;
    },

    /** Writes over an object only if it is still the one read; `undefined`: a new one. */
    async put(
      connection: DavConnection,
      href: string,
      text: string,
      etag: string | undefined,
    ): Promise<void> {
      await connections.client(connection).ask(href, {
        method: 'PUT',
        headers: {
          'content-type': CALENDAR_TYPE,
          ...(etag === undefined ? { 'if-none-match': '*' } : etag && { 'if-match': etag }),
        },
        body: text,
      });
      cache.touched(keyOf(connection, calendarOf(href)));
    },

    async remove(connection: DavConnection, { href, etag }: CalendarObject) {
      await connections.client(connection).ask(href, {
        method: 'DELETE',
        headers: { ...(etag && { 'if-match': etag }) },
      });
      cache.touched(keyOf(connection, calendarOf(href)));
    },

    /** To another calendar of the connection: moved, or made there and removed where refused. */
    async move(connection: DavConnection, found: CalendarObject, calendar: string) {
      const href = new URL(found.href.split('/').at(-1) ?? '', calendar).href;
      const response = await connections.client(connection).request(found.href, {
        method: 'MOVE',
        headers: { destination: href, overwrite: 'F' },
      });
      if (!response.ok) {
        await this.put(connection, href, found.object.text, undefined);
        await this.remove(connection, found);
      }
      cache.touched(keyOf(connection, calendarOf(found.href)));
      cache.touched(keyOf(connection, calendar));
      return href;
    },
  };
}

export type EventGateway = ReturnType<typeof createEventGateway>;
