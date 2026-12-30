import type { ProviderCall } from '@ismou-workspace/app-server';
import {
  type CalendarEvent,
  type CalendarEventFields,
  eventSearchRank,
  type InstantRange,
  isOccurrenceStart,
  MAX_EVENT_SEARCH_RESULTS,
  type Reply,
} from '@ismou-workspace/calendar-contracts';
import type { ProviderEntity } from '@ismou-workspace/contracts';
import { HTTPException } from 'hono/http-exception';
import type { CalendarGateway, DavCalendar } from '../calendars/calendar.gateway';
import type { DavConnection } from '../connections/dav-connection.repository';
import { notFound } from '../connections/dav-errors';
import { answering, type DavSources } from '../connections/dav-sources';
import type { DavRefRepository } from '../refs/dav-ref.repository';
import type { CalendarObject, EventGateway } from './event.gateway';
import { type EventView, viewOf, viewsIn, wholeViews } from './event.views';
import { occurrenceId, parseEventId } from './event-ids';
import { eventData, type ObjectToWrite, type Reader, writeObject } from './ical.mapper';
import { expandRule } from './recurrence.mapper';

/* What can be done with the events of the account's connections, operations and tools alike. */

/** How long a deleted event can be put back, from memory. */
const RESTORABLE_MS = 24 * 60 * 60 * 1000;
/** Past this many events, a search looks at the last year and the next. */
const SEARCHED_WHOLE = 5000;
const YEAR_MS = 365 * 86_400_000;
const PARTSTAT: Readonly<Record<Reply, string>> = {
  accepted: 'ACCEPTED',
  tentative: 'TENTATIVE',
  declined: 'DECLINED',
};

/** An event found: where it is, and what its object says. */
export interface Found {
  connection: DavConnection & { home: string };
  calendar: DavCalendar;
  object: CalendarObject;
  refId: string;
  /** Of one occurrence. */
  start: number | undefined;
  view: EventView;
}

export interface DavEventServiceOptions {
  sources: DavSources;
  calendars: CalendarGateway;
  events: EventGateway;
  refs: DavRefRepository;
}

/** Whether the times or the rule of an event differ. */
const moved = (before: CalendarEvent, fields: CalendarEventFields) =>
  Date.parse(before.start) !== Date.parse(fields.start) ||
  Date.parse(before.end) !== Date.parse(fields.end) ||
  before.allDay !== fields.allDay ||
  before.timeZone !== fields.timeZone ||
  JSON.stringify(before.recurrence) !== JSON.stringify(fields.recurrence);

/** The event the fields make of `before`: its guests keep what they answered. */
function changed(before: CalendarEvent, fields: CalendarEventFields): CalendarEvent {
  const known = new Map(before.guests.map((guest) => [guest.address, guest.answer]));
  return {
    ...before,
    ...fields,
    guests: fields.guests.map(({ name, address }) => ({
      name,
      address,
      answer: (address && known.get(address)) || null,
    })),
  };
}

export function createDavEventService({
  sources,
  calendars,
  events,
  refs,
}: DavEventServiceOptions) {
  /** By ref: what was deleted lately, to put back. */
  const deleted = new Map<string, { text: string; href: string; until: number }>();

  const readerOf = async (
    connection: DavConnection,
    calendar: DavCalendar,
    ownerId: string,
  ): Promise<Reader> => ({
    ownerId,
    addresses: await calendars.addresses(connection),
    color: calendar.color,
  });

  const writableFlag = (connection: DavConnection, calendar: DavCalendar) =>
    !(connection.writable && calendar.writable);

  function entityOf(
    connection: DavConnection,
    calendar: DavCalendar,
    calendarId: string,
    view: EventView,
  ): ProviderEntity {
    return {
      id: view.id,
      parentId: calendarId,
      url: null,
      createdAt: null,
      updatedAt: null,
      place: connection.id,
      ...(writableFlag(connection, calendar) && { writable: false }),
      data: view.data,
    };
  }

  const calendarRef = (connection: DavConnection, url: string) =>
    refs.ensure(connection.id, [{ kind: 'calendar', href: url }])[0]?.id ?? '';

  const refsFor = (connection: DavConnection, objects: readonly CalendarObject[]) =>
    refs.ensure(
      connection.id,
      objects.map(({ href, object }) => ({ kind: 'event', href, serverId: object.uid })),
    );

  async function calendarAt(connection: DavConnection & { home: string }, url: string) {
    const calendar = (await answering(connection, () => calendars.list(connection))).find(
      (found) => found.url === url,
    );
    if (!calendar) throw notFound();
    return calendar;
  }

  /** The calendar an id names. */
  async function calendarById(ownerId: string, calendarId: string) {
    const ref = refs.find(calendarId);
    if (ref?.kind !== 'calendar') throw notFound();
    const connection = sources.connection(ownerId, ref.connectionId);
    return { connection, calendar: await calendarAt(connection, ref.href) };
  }

  /** The event an id names: a 404 once the server has it no more. */
  async function find(ownerId: string, entityId: string): Promise<Found> {
    const { refId, start } = parseEventId(entityId);
    const ref = refs.find(refId);
    if (ref?.kind !== 'event') throw notFound();
    const connection = sources.connection(ownerId, ref.connectionId);
    const calendar = await calendarAt(connection, new URL('.', ref.href).href);
    const object = await answering(connection, () => events.get(connection, calendar, ref.href));
    if (!object) throw notFound();
    const view = viewOf(
      object.object,
      refId,
      await answering(connection, () => readerOf(connection, calendar, ownerId)),
      start,
    );
    if (!view) throw notFound();
    return { connection, calendar, object, refId, start, view };
  }

  const entity = (found: Found) =>
    entityOf(
      found.connection,
      found.calendar,
      calendarRef(found.connection, found.calendar.url),
      found.view,
    );

  /** What the calendars a call covers hold, as `pick` takes it from each object. */
  async function gather(
    call: ProviderCall,
    within: string | undefined,
    read: (connection: DavConnection, calendar: DavCalendar) => Promise<CalendarObject[]>,
    pick: (object: CalendarObject, refId: string, reader: Reader) => EventView[],
  ): Promise<ProviderEntity[]> {
    return sources.gather(call, async (connection) => {
      const all = await answering(connection, () => calendars.list(connection));
      const covered = within
        ? all.filter(({ url }) => refs.findByHref(connection.id, url)?.id === within)
        : all;
      const lists = await Promise.all(
        covered.map((calendar) =>
          answering(connection, async () => {
            const [objects, reader] = await Promise.all([
              read(connection, calendar),
              readerOf(connection, calendar, call.ownerId),
            ]);
            const ids = refsFor(connection, objects);
            const calendarId = calendarRef(connection, calendar.url);
            return objects.flatMap((object, index) =>
              pick(object, ids[index]?.id ?? '', reader).map((view) =>
                entityOf(connection, calendar, calendarId, view),
              ),
            );
          }),
        ),
      );
      return lists.flat();
    });
  }

  /** Every object, or past `SEARCHED_WHOLE` those of the last year and the next. */
  async function searched(connection: DavConnection, calendar: DavCalendar) {
    const all = await events.all(connection, calendar);
    if (all.length <= SEARCHED_WHOLE) return all;
    const now = Date.now();
    const range = { from: new Date(now - YEAR_MS), to: new Date(now + YEAR_MS) };
    return all.filter(({ object }) => {
      const start = Date.parse(object.master?.event.start ?? '');
      return (
        object.master?.event.recurrence !== null ||
        !(start < range.from.getTime() || start > range.to.getTime())
      );
    });
  }

  /** Those whose titles match first; the coming ones soonest first, then the past, latest first. */
  function ordered(
    found: readonly ProviderEntity[],
    rankOf: (event: CalendarEvent) => number | undefined,
    limit = MAX_EVENT_SEARCH_RESULTS,
  ): ProviderEntity[] {
    const now = Date.now();
    return found
      .flatMap((item) => {
        const data = item.data as CalendarEvent;
        const rank = rankOf(data);
        const past = !data.recurrence && Date.parse(data.end) <= now;
        const start = Date.parse(data.start);
        return rank === undefined ? [] : [{ item, rank, past, order: past ? -start : start }];
      })
      .sort(
        (left, right) =>
          left.rank - right.rank ||
          Number(left.past) - Number(right.past) ||
          left.order - right.order,
      )
      .slice(0, limit)
      .map(({ item }) => item);
  }

  /** What an object's components are, to be written back changed. */
  async function partsOf(found: Found): Promise<ObjectToWrite> {
    const { connection, calendar, object } = found;
    const { uid, master, overrides } = object.object;
    const reader = await readerOf(connection, calendar, '');
    return {
      uid,
      master: master ? eventData(master, reader) : undefined,
      overrides: overrides.map((override) =>
        eventData(override, reader, { id: found.refId, start: override.recurrenceId ?? '' }),
      ),
      addresses: reader.addresses,
      keptRule: master?.simplified ? { removed: [], restored: [] } : undefined,
      organizer: [...reader.addresses][0],
    };
  }

  /** Writes the object back changed, by its etag. */
  async function save({ connection, object }: Found, parts: ObjectToWrite) {
    const text = writeObject(object.object.text, parts);
    await answering(connection, () => events.put(connection, object.href, text, object.etag));
  }

  async function writable(ownerId: string, entityId: string) {
    const found = await find(ownerId, entityId);
    sources.assertWritable(found.connection);
    if (!found.calendar.writable) {
      throw new HTTPException(403, { message: `“${found.calendar.name}” can only be read.` });
    }
    return found;
  }

  const onlyHere = (server: string) =>
    new HTTPException(409, { message: `This series can only be changed on ${server}.` });

  /** The occurrence a write is about: the event's, or the one of `occurrence` in its series. */
  async function occurrenceOf(ownerId: string, entityId: string, occurrence: string | undefined) {
    if (occurrence === undefined) return writable(ownerId, entityId);
    const { refId } = parseEventId(entityId);
    return writable(ownerId, occurrenceId(refId, occurrence));
  }

  return {
    find,
    entity,
    occurrenceOf,
    calendarById,

    async read(call: ProviderCall, entityId: string): Promise<ProviderEntity> {
      return entity(await find(call.ownerId, entityId));
    },

    async between(call: ProviderCall, range: InstantRange, within?: string) {
      return gather(
        call,
        within,
        (connection, calendar) => events.between(connection, calendar, range),
        ({ object }, refId, reader) => viewsIn(object, refId, reader, range),
      );
    },

    /** The events at any date that match, series whole. */
    async matching(
      call: ProviderCall,
      rankOf: (event: CalendarEvent) => number | undefined,
      limit: number | undefined,
      within?: string,
    ) {
      const found = await gather(call, within, searched, ({ object }, refId, reader) =>
        wholeViews(object, refId, reader),
      );
      return ordered(found, rankOf, limit);
    },

    search(call: ProviderCall, words: string, limit: number | undefined, within?: string) {
      return this.matching(call, (event) => eventSearchRank(event, words), limit, within);
    },

    async create(call: ProviderCall, calendarId: string, fields: CalendarEventFields) {
      const { connection, calendar } = await calendarById(call.ownerId, calendarId);
      sources.assertWritable(connection);
      if (!calendar.writable) {
        throw new HTTPException(403, { message: `“${calendar.name}” can only be read.` });
      }
      const addresses = await answering(connection, () => calendars.addresses(connection));
      const base: CalendarEvent = {
        ...fields,
        exceptions: [],
        guests: [],
        series: null,
        color: calendar.color,
        reminder: null,
        organizer: null,
        answer: null,
        untold: false,
        createdBy: { accountId: call.actorId, appId: call.appId },
      };
      const href = await answering(connection, () =>
        events.create(connection, calendar.url, (uid) =>
          writeObject(undefined, {
            uid,
            master: changed(base, fields),
            overrides: [],
            addresses,
            organizer: [...addresses][0],
          }),
        ),
      );
      const [ref] = refs.ensure(connection.id, [{ kind: 'event', href }]);
      return entity(await find(call.ownerId, ref?.id ?? ''));
    },

    /** Writes the event's fields, and moves it when `parentId` names another calendar. */
    async update(
      ownerId: string,
      entityId: string,
      parentId: string | undefined,
      fields: CalendarEventFields | undefined,
    ) {
      let found = await writable(ownerId, entityId);
      const destination =
        parentId !== undefined && refs.find(parentId)?.href !== found.calendar.url
          ? await calendarById(ownerId, parentId)
          : undefined;
      if (destination && destination.connection.id !== found.connection.id) {
        throw new HTTPException(400, {
          message: 'An event moves between the calendars of one server.',
        });
      }
      if (destination && !destination.calendar.writable) {
        throw new HTTPException(403, {
          message: `“${destination.calendar.name}” can only be read.`,
        });
      }

      if (fields) {
        const parts = await partsOf(found);
        const { master } = parts;
        const occurrence = found.start;
        if (occurrence !== undefined) {
          if (fields.recurrence) {
            throw new HTTPException(400, { message: 'An occurrence does not repeat.' });
          }
          const start = new Date(occurrence).toISOString();
          const others = parts.overrides.filter(
            ({ series }) => Date.parse(series?.start ?? '') !== occurrence,
          );
          parts.overrides = [
            ...others,
            {
              ...changed(found.view.data, fields),
              recurrence: null,
              exceptions: [],
              series: { id: found.refId, start },
            },
          ];
        } else if (master) {
          if (parts.keptRule) throw onlyHere(found.connection.name);
          const times = moved(master, fields);
          parts.master = changed(master, fields);
          if (times) {
            // Other times: what was removed or changed alone no longer matches.
            parts.master.exceptions = [];
            parts.overrides = [];
            parts.sequence = Date.now() % 1_000_000_000;
          }
        }
        await save(found, parts);
        found = await find(ownerId, found.view.id);
      }

      if (destination) {
        const { connection, object, refId } = found;
        const href = await answering(connection, () =>
          events.move(connection, object, destination.calendar.url),
        );
        refs.move(connection.id, object.href, href);
        return entity(await find(ownerId, refId));
      }
      return entity(found);
    },

    /** Removes the event; a whole object can be put back for a day, from memory. */
    async remove(ownerId: string, entityId: string): Promise<void> {
      const found = await writable(ownerId, entityId);
      if (found.start !== undefined) {
        await this.removeOccurrence(ownerId, entityId, new Date(found.start).toISOString());
        return;
      }
      const { connection, object, refId } = found;
      await answering(connection, () => events.remove(connection, object));
      for (const [id, { until }] of deleted) if (until < Date.now()) deleted.delete(id);
      deleted.set(refId, {
        text: object.object.text,
        href: object.href,
        until: Date.now() + RESTORABLE_MS,
      });
    },

    /** Puts a removed event back; its id stays. */
    async restore(ownerId: string, entityId: string): Promise<ProviderEntity> {
      const { refId } = parseEventId(entityId);
      const ref = refs.find(refId);
      if (ref?.kind !== 'event') throw notFound();
      const connection = sources.connection(ownerId, ref.connectionId);
      sources.assertWritable(connection);
      const kept = deleted.get(refId);
      if (!kept || kept.until < Date.now()) {
        throw new HTTPException(409, { message: 'It can’t be brought back any more.' });
      }
      await answering(connection, () => events.put(connection, kept.href, kept.text, undefined));
      deleted.delete(refId);
      return entity(await find(ownerId, refId));
    },

    async removeOccurrence(ownerId: string, entityId: string, occurrence: string) {
      const found = await writable(ownerId, parseEventId(entityId).refId);
      const parts = await partsOf(found);
      const at = Date.parse(occurrence);
      this.assertOccurrence(found, parts, at);
      parts.overrides = parts.overrides.filter(
        ({ series }) => Date.parse(series?.start ?? '') !== at,
      );
      if (parts.keptRule) parts.keptRule.removed.push(occurrence);
      else if (parts.master) parts.master.exceptions = [...parts.master.exceptions, occurrence];
      await save(found, parts);
      return found;
    },

    /** Refuses a start the series doesn't have, removed or changed ones included. */
    assertOccurrence(found: Found, parts: ObjectToWrite, at: number) {
      const series = parts.master;
      const known =
        parts.overrides.some(({ series: of }) => Date.parse(of?.start ?? '') === at) ||
        (series?.exceptions.some((start) => Date.parse(start) === at) ?? false) ||
        (parts.keptRule
          ? expandRule(found.object.object, { from: new Date(at), to: new Date(at + 1) }).length > 0
          : series !== undefined &&
            series.recurrence !== null &&
            isOccurrenceStart({ ...series, exceptions: [] }, new Date(at)));
      if (!known) throw new HTTPException(400, { message: 'Not an occurrence of this series.' });
    },

    /** One occurrence becomes `fields`, alone. */
    async updateOccurrence(
      ownerId: string,
      entityId: string,
      occurrence: string,
      fields: CalendarEventFields,
    ) {
      const { refId } = parseEventId(entityId);
      const series = await writable(ownerId, refId);
      const parts = await partsOf(series);
      const at = Date.parse(occurrence);
      this.assertOccurrence(series, parts, at);
      const start = new Date(at).toISOString();
      const base = parts.overrides.find((event) => Date.parse(event.series?.start ?? '') === at);
      const from = base ?? parts.master;
      if (!from) throw notFound();
      parts.overrides = [
        ...parts.overrides.filter((event) => event !== base),
        {
          ...changed(from, fields),
          recurrence: null,
          exceptions: [],
          series: { id: refId, start },
        },
      ];
      if (parts.keptRule) parts.keptRule.restored.push(start);
      else if (parts.master) {
        parts.master.exceptions = parts.master.exceptions.filter(
          (other) => Date.parse(other) !== at,
        );
      }
      await save(series, parts);
      return entity(await find(ownerId, occurrenceId(refId, start)));
    },

    /** An occurrence removed or changed becomes again what its series says. */
    async restoreOccurrence(ownerId: string, entityId: string, occurrence: string) {
      const found = await writable(ownerId, parseEventId(entityId).refId);
      const parts = await partsOf(found);
      const at = Date.parse(occurrence);
      this.assertOccurrence(found, parts, at);
      parts.overrides = parts.overrides.filter(
        ({ series }) => Date.parse(series?.start ?? '') !== at,
      );
      if (parts.keptRule) parts.keptRule.restored.push(occurrence);
      else if (parts.master) {
        parts.master.exceptions = parts.master.exceptions.filter(
          (start) => Date.parse(start) !== at,
        );
      }
      await save(found, parts);
      return find(ownerId, found.refId).then(entity);
    },

    /** The account's answer to an invitation: its server tells the organizer. */
    async respond(
      ownerId: string,
      entityId: string,
      answer: Reply,
      occurrence: string | undefined,
    ) {
      const found = await occurrenceOf(ownerId, entityId, occurrence);
      if (!found.view.data.organizer) {
        throw new HTTPException(409, { message: 'There is no invitation to answer.' });
      }
      const parts = await partsOf(found);
      const at = found.start;
      // An occurrence answered alone becomes a changed one.
      if (
        at !== undefined &&
        !parts.overrides.some(({ series }) => Date.parse(series?.start ?? '') === at)
      ) {
        parts.overrides = [...parts.overrides, found.view.data];
      }
      parts.answer = {
        occurrence: found.start ?? 0,
        partstat: PARTSTAT[answer],
      };
      await save(found, parts);
      return entity(await find(ownerId, found.view.id));
    },

    /** Where a new event goes when no calendar is named: the server's default one. */
    async defaultCalendar(call: ProviderCall): Promise<string> {
      const connection = sources.placeFor(call);
      return answering(connection, async () => {
        const writable = (await calendars.list(connection)).filter((calendar) => calendar.writable);
        const main = await calendars.defaultUrl(connection);
        const found = writable.find(({ url }) => url === main) ?? writable[0];
        if (!found) {
          throw new HTTPException(422, { message: 'There is no calendar to add to.' });
        }
        return calendarRef(connection, found.url);
      });
    },
  };
}

export type DavEventService = ReturnType<typeof createDavEventService>;
