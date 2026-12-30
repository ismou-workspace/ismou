import { randomUUID } from 'node:crypto';
import type { CalendarColor, CalendarFields } from '@ismou-workspace/calendar-contracts';
import type { DavEntry } from '../connections/dav.client';
import type { DavConnection } from '../connections/dav-connection.repository';
import type { DavConnectionService } from '../connections/dav-connection.service';
import { childNames, hrefOf, listOf, textOf } from '../connections/dav-props';
import { escapeXml, xmlDocument } from '../connections/dav-xml';
import { hexOf, tintOf } from './dav-calendar.mapper';

/* The calendars of a connection that hold events. */

export interface DavCalendar {
  url: string;
  name: string;
  color: CalendarColor;
  writable: boolean;
  /** Where its events' times are meant, when it says. */
  timeZone: string | undefined;
}

const PROPS = [
  'd:resourcetype',
  'd:displayname',
  'ic:calendar-color',
  'c:supported-calendar-component-set',
  'd:current-user-privilege-set',
  'c:calendar-timezone',
];

const WRITE_PRIVILEGES = ['writeContent', 'write', 'all'];

function writable(entry: DavEntry, subscribed: boolean): boolean {
  if (subscribed) return false;
  const set = entry.props.currentUserPrivilegeSet as { privilege?: unknown } | undefined;
  // A server that doesn't say refuses writes itself.
  return (
    !set ||
    listOf(set.privilege).some((privilege) =>
      childNames(privilege).some((name) => WRITE_PRIVILEGES.includes(name)),
    )
  );
}

/** Whether the collection takes events: unsaid means everything. */
function takesEvents(entry: DavEntry): boolean {
  const set = entry.props.supportedCalendarComponentSet as { comp?: unknown } | undefined;
  if (!set) return true;
  return listOf<{ _attributes?: { name?: string } }>(set.comp).some(
    (comp) => comp?._attributes?.name === 'VEVENT',
  );
}

function calendarOf(entry: DavEntry): DavCalendar | undefined {
  const types = childNames(entry.props.resourcetype);
  const subscribed = types.includes('subscribed');
  if (!(types.includes('calendar') || subscribed) || !takesEvents(entry)) return undefined;
  const zone = /^TZID:(.+)$/m.exec(textOf(entry.props.calendarTimezone) ?? '')?.[1]?.trim();
  return {
    url: entry.href,
    name: textOf(entry.props.displayname) || decodeURIComponent(entry.href.split('/').at(-2) ?? ''),
    color: tintOf(textOf(entry.props.calendarColor)),
    writable: writable(entry, subscribed),
    timeZone: zone,
  };
}

export function createCalendarGateway({ connections }: { connections: DavConnectionService }) {
  /** By connection: the account's own addresses, which don't change. */
  const owners = new Map<string, Promise<ReadonlySet<string>>>();

  /** The named property of the principal, whatever its case (`tsdav` renders it its way). */
  async function ofPrincipal(connection: DavConnection, property: string): Promise<unknown> {
    if (!connection.principalUrl) return undefined;
    const [entry] = await connections
      .client(connection)
      .propfind(connection.principalUrl, [`c:${property}`], '0');
    const wanted = property.replaceAll('-', '').toLowerCase();
    return Object.entries(entry?.props ?? {}).find(([name]) => name.toLowerCase() === wanted)?.[1];
  }

  const propertyUpdate = (fields: CalendarFields) =>
    `<d:displayname>${escapeXml(fields.name)}</d:displayname><ic:calendar-color>${hexOf(fields.color)}</ic:calendar-color>`;

  async function list(connection: DavConnection & { home: string }): Promise<DavCalendar[]> {
    const entries = await connections.client(connection).propfind(connection.home, PROPS, '1');
    return entries.flatMap((entry) => calendarOf(entry) ?? []);
  }

  return {
    list,

    /** The account's addresses, lower case. */
    addresses(connection: DavConnection): Promise<ReadonlySet<string>> {
      let known = owners.get(connection.id);
      if (!known) {
        known = ofPrincipal(connection, 'calendar-user-address-set').then((value) => {
          const hrefs = listOf<unknown>((value as { href?: unknown } | undefined)?.href);
          return new Set(
            hrefs.flatMap((href) => {
              const text = textOf(href)?.toLowerCase();
              return text?.startsWith('mailto:') ? [text.slice(7)] : [];
            }),
          );
        });
        known.catch(() => owners.delete(connection.id));
        owners.set(connection.id, known);
      }
      return known;
    },

    /** The calendar the server itself files invitations in. */
    async defaultUrl(connection: DavConnection): Promise<string | undefined> {
      const value = await ofPrincipal(connection, 'schedule-default-calendar-URL');
      return hrefOf(value, connection.principalUrl ?? '');
    },

    async create(connection: DavConnection & { home: string }, fields: CalendarFields) {
      const url = new URL(`${randomUUID()}/`, connection.home).href;
      await connections.client(connection).ask(url, {
        method: 'MKCALENDAR',
        headers: { 'content-type': 'application/xml; charset=utf-8' },
        body: xmlDocument(
          'c:mkcalendar',
          `<d:set><d:prop>${propertyUpdate(fields)}<c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set></d:prop></d:set>`,
        ),
      });
      return url;
    },

    async update(connection: DavConnection, url: string, fields: CalendarFields) {
      await connections
        .client(connection)
        .multistatus(
          url,
          'PROPPATCH',
          xmlDocument(
            'd:propertyupdate',
            `<d:set><d:prop>${propertyUpdate(fields)}</d:prop></d:set>`,
          ),
        );
    },

    async remove(connection: DavConnection, url: string) {
      await connections.client(connection).ask(url, { method: 'DELETE' });
    },
  };
}

export type CalendarGateway = ReturnType<typeof createCalendarGateway>;
