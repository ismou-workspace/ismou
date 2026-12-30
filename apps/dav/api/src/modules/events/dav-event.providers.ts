import type { ProviderCall, Providers, TypeProvider } from '@ismou-workspace/app-server';
import {
  CALENDAR_TYPE_ID,
  type CalendarEvent,
  CalendarEventInputSchema,
  EVENT_OPERATIONS,
  EVENT_TYPE_ID,
  EventListParamsSchema,
  EventResponseSchema,
  EventSearchParamsSchema,
  EventWithParamsSchema,
  OccurrenceReferenceSchema,
  OccurrenceUpdateSchema,
} from '@ismou-workspace/calendar-contracts';
import type { ProviderEntity } from '@ismou-workspace/contracts';
import { HTTPException } from 'hono/http-exception';
import type { DavSources } from '../connections/dav-sources';
import {
  done,
  operationBody,
  parseInput,
  parseOrRefuse,
  requireMethod,
} from '../providing/provider-input';
import type { DavRefRepository } from '../refs/dav-ref.repository';
import type { DavEventService } from './dav-event.service';
import { createDavEventTools } from './dav-event-tools';
import { parseEventId } from './event-ids';

export interface DavEventProvidersOptions {
  service: DavEventService;
  sources: DavSources;
  refs: DavRefRepository;
}

/**
 * The events of the account's servers, as `calendar.event` in their calendars. A list by range
 * gives series whole with their occurrences; one whose rule can't be said, its occurrences.
 */
export function createDavEventProviders({
  service,
  sources,
  refs,
}: DavEventProvidersOptions): Providers {
  /** A shared event alone, while it exists. */
  async function shared(call: ProviderCall, entityId: string): Promise<ProviderEntity[]> {
    try {
      return [await service.read(call, entityId)];
    } catch (error) {
      if (error instanceof HTTPException && error.status === 404) return [];
      throw error;
    }
  }

  async function list(call: ProviderCall, params: Record<string, string>) {
    const { within } = call;
    const sharedEvent = within?.type === EVENT_TYPE_ID ? within.id : undefined;
    const calendarId = within?.type === CALENDAR_TYPE_ID ? within.id : undefined;
    if (within && !sharedEvent && !calendarId) return [];
    if (params.search !== undefined) {
      const { search, limit } = parseOrRefuse(EventSearchParamsSchema, params);
      return sharedEvent
        ? shared(call, sharedEvent)
        : service.search(call, search, limit, calendarId);
    }
    if (params.with !== undefined) {
      const { with: addresses, limit } = parseOrRefuse(EventWithParamsSchema, params);
      const invited = ({ guests }: CalendarEvent) =>
        guests.some(({ address }) => address && addresses.includes(address)) ? 0 : undefined;
      if (sharedEvent) {
        return (await shared(call, sharedEvent)).filter(
          (event) => invited(event.data as CalendarEvent) === 0,
        );
      }
      return service.matching(call, invited, limit, calendarId);
    }
    const range = parseOrRefuse(EventListParamsSchema, params);
    const asked = { from: new Date(range.from), to: new Date(range.to) };
    if (sharedEvent) {
      return (await shared(call, sharedEvent)).filter((event) => {
        const { start, end, recurrence } = event.data as CalendarEvent;
        return (
          recurrence !== null || (Date.parse(start) < +asked.to && Date.parse(end) > +asked.from)
        );
      });
    }
    return (await service.between(call, asked, calendarId)).slice(0, range.limit);
  }

  const provider: TypeProvider = {
    list,
    read: (call, entityId) => service.read(call, entityId),

    async contains(_call, ancestor, entityId) {
      const ref = refs.find(parseEventId(entityId).refId);
      if (ref?.kind !== 'event') return false;
      if (ancestor.type === CALENDAR_TYPE_ID) {
        const calendar = refs.find(ancestor.id);
        return calendar?.connectionId === ref.connectionId && ref.href.startsWith(calendar.href);
      }
      return ancestor.type === EVENT_TYPE_ID && ancestor.id === ref.id;
    },

    // Live updates: its series and calendar, told by its refs.
    async ancestors(_call, entityId) {
      const { refId, start } = parseEventId(entityId);
      const ref = refs.find(refId);
      if (!ref) return [];
      const calendar = refs.findByHref(ref.connectionId, new URL('.', ref.href).href);
      return [
        ...(start === undefined ? [] : [{ type: EVENT_TYPE_ID, id: refId }]),
        ...(calendar ? [{ type: CALENDAR_TYPE_ID, id: calendar.id }] : []),
      ];
    },

    async create(call, calendarId, input) {
      if (calendarId === null) {
        throw new HTTPException(400, { message: 'An event is created in a calendar.' });
      }
      const fields = await parseInput(CalendarEventInputSchema, input);
      return service.create(call, calendarId, fields);
    },

    async update({ ownerId }, entityId, { parentId, input }) {
      const fields = input ? await parseInput(CalendarEventInputSchema, input) : undefined;
      return service.update(ownerId, entityId, parentId, fields);
    },

    delete: ({ ownerId }, entityId) => service.remove(ownerId, entityId),

    operations: {
      [EVENT_OPERATIONS.trash]: async ({ ownerId }, entityId, request) => {
        requireMethod(request, 'POST');
        await service.remove(ownerId, entityId);
        return done();
      },
      [EVENT_OPERATIONS.restore]: async ({ ownerId }, entityId, request) => {
        requireMethod(request, 'POST');
        await service.restore(ownerId, entityId);
        return done();
      },
      [EVENT_OPERATIONS.deleteOccurrence]: async ({ ownerId }, entityId, request) => {
        const { start } = await operationBody(OccurrenceReferenceSchema, request);
        await service.removeOccurrence(ownerId, entityId, start);
        return done();
      },
      [EVENT_OPERATIONS.updateOccurrence]: async ({ ownerId }, entityId, request) => {
        const { start, event } = await operationBody(OccurrenceUpdateSchema, request);
        return Response.json(await service.updateOccurrence(ownerId, entityId, start, event));
      },
      [EVENT_OPERATIONS.restoreOccurrence]: async ({ ownerId }, entityId, request) => {
        const { start } = await operationBody(OccurrenceReferenceSchema, request);
        await service.restoreOccurrence(ownerId, entityId, start);
        return done();
      },
      [EVENT_OPERATIONS.respond]: async ({ ownerId, actorId }, entityId, request) => {
        const { answer, occurrence } = await operationBody(EventResponseSchema, request);
        if (actorId !== ownerId) {
          throw new HTTPException(403, { message: 'Only the invited person answers.' });
        }
        return Response.json(await service.respond(ownerId, entityId, answer, occurrence));
      },
    },

    tools: createDavEventTools(service),

    active: sources.active,
    writable: sources.writable,
    places: (call) => sources.places(call),
  };

  return { [EVENT_TYPE_ID]: provider };
}
