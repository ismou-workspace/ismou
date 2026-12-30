import type { ProviderCall, ToolContext, TypeProvider } from '@ismou-workspace/app-server';
import {
  type CalendarEvent,
  CalendarEventInputSchema,
  CancelEventSchema,
  EditEventSchema,
  eventInputOf,
  RescheduleSchema,
  RespondToolSchema,
  ScheduleSchema,
} from '@ismou-workspace/calendar-contracts';
import type { ToolResult } from '@ismou-workspace/contracts';
import { NeedsError } from '@ismou-workspace/server-kit';
import { HTTPException } from 'hono/http-exception';
import { invitesOf } from '../calendars/dav-calendar.providers';
import type { DavEventService, Found } from './dav-event.service';

const INVITE = 'The server tells its guests: agree to go on.';
const ANSWER = 'The server tells the organizer: agree to go on.';
const LOSE =
  'The occurrences removed or changed alone in this series are lost: agree to move it all.';

/** The target of a tool of `target: "entity"`: the platform checked there is one. */
const targetOf = ({ entityId }: ToolContext) => entityId as string;

const inputOf = (event: CalendarEvent) => ({
  ...eventInputOf(event),
  recurrence: event.recurrence,
});

/**
 * The tools of `calendar.event`: each answers the event as it is now and the call that takes it
 * back, unless guests were told, which nothing takes back.
 */
export function createDavEventTools(service: DavEventService): NonNullable<TypeProvider['tools']> {
  /** A server that emails guests does so on any write: agreed to first. */
  const tells = (found: Found, guests: readonly unknown[]) =>
    guests.length > 0 && invitesOf(found.connection) === 'source';

  function agreed({ confirmed }: ToolContext, tell: boolean): void {
    if (tell && !confirmed) throw new NeedsError('invite', INVITE);
  }

  /** Changes an event, or with `occurrence` one of its series, and answers what takes it back. */
  async function change(
    call: ProviderCall,
    tool: ToolContext,
    occurrence: string | undefined,
    build: (before: CalendarEvent) => object,
    back: (before: CalendarEvent) => NonNullable<ToolResult['undo']>,
  ): Promise<ToolResult> {
    const id = targetOf(tool);
    const found = await service.occurrenceOf(call.ownerId, id, occurrence);
    const before = found.view.data;
    const fields = CalendarEventInputSchema.parse(build(before));
    const tell = tells(found, [...before.guests, ...fields.guests]);
    const series = before.recurrence !== null && found.start === undefined;
    const retimed =
      series &&
      before.exceptions.length > 0 &&
      (Date.parse(fields.start) !== Date.parse(before.start) ||
        Date.parse(fields.end) !== Date.parse(before.end));
    if (retimed && !tool.confirmed) throw new NeedsError('destroy', LOSE);
    agreed(tool, tell);
    const entity =
      occurrence === undefined
        ? await service.update(call.ownerId, id, undefined, fields)
        : await service.updateOccurrence(call.ownerId, id, occurrence, fields);
    return {
      entity,
      ...(!tell && {
        undo:
          occurrence === undefined
            ? back(before)
            : { tool: 'restore', entity: id, input: { occurrence } },
      }),
    };
  }

  return {
    async schedule(call, tool): Promise<ToolResult> {
      const { notes, ...input } = ScheduleSchema.parse(tool.input);
      const fields = CalendarEventInputSchema.parse({ ...input, description: notes });
      const calendarId = tool.parentId ?? (await service.defaultCalendar(call));
      const { connection } = await service.calendarById(call.ownerId, calendarId);
      const tell = fields.guests.length > 0 && invitesOf(connection) === 'source';
      agreed(tool, tell);
      const entity = await service.create(call, calendarId, fields);
      return {
        entity,
        ...(!tell && { undo: { tool: 'cancel', entity: entity.id, input: {} } }),
      };
    },

    reschedule(call, tool) {
      const { occurrence, ...times } = RescheduleSchema.parse(tool.input);
      return change(
        call,
        tool,
        occurrence,
        (before) => ({ ...inputOf(before), ...times }),
        ({ start, end, allDay, timeZone }) => ({
          tool: 'reschedule',
          entity: targetOf(tool),
          input: { start, end, allDay, timeZone },
        }),
      );
    },

    edit(call, tool) {
      const { occurrence, notes, ...patch } = EditEventSchema.parse(tool.input);
      return change(
        call,
        tool,
        occurrence,
        (before) => ({
          ...inputOf(before),
          ...patch,
          ...(notes !== undefined && { description: notes }),
        }),
        (before) => ({
          tool: 'edit',
          entity: targetOf(tool),
          input: {
            ...(patch.title !== undefined && { title: before.title }),
            ...(patch.location !== undefined && { location: before.location }),
            ...(notes !== undefined && { notes: before.description }),
            ...(patch.guests !== undefined && { guests: eventInputOf(before).guests ?? [] }),
          },
        }),
      );
    },

    async cancel(call, tool): Promise<ToolResult> {
      const id = targetOf(tool);
      const { occurrence } = CancelEventSchema.parse(tool.input);
      const found = await service.occurrenceOf(call.ownerId, id, occurrence);
      const tell = tells(found, found.view.data.organizer ? [] : found.view.data.guests);
      agreed(tool, tell);
      // Cancelling an occurrence by its own id takes it out of its series.
      const at =
        occurrence ?? (found.start === undefined ? undefined : new Date(found.start).toISOString());
      const input: Record<string, string> = at ? { occurrence: at } : {};
      const undo = !tell && { undo: { tool: 'restore', entity: found.refId, input } };
      if (at === undefined) {
        await service.remove(call.ownerId, id);
        // No entity in the answer: the platform reports it gone.
        return { ...undo };
      }
      await service.removeOccurrence(call.ownerId, found.refId, at);
      return { entity: await service.read(call, found.refId), ...undo };
    },

    async restore(call, tool): Promise<ToolResult> {
      const id = targetOf(tool);
      const { occurrence } = CancelEventSchema.parse(tool.input);
      if (occurrence === undefined) return { entity: await service.restore(call.ownerId, id) };
      const found = await service.find(call.ownerId, id);
      agreed(tool, tells(found, found.view.data.guests));
      return { entity: await service.restoreOccurrence(call.ownerId, id, occurrence) };
    },

    async respond(call, tool): Promise<ToolResult> {
      const id = targetOf(tool);
      const { answer, occurrence } = RespondToolSchema.parse(tool.input);
      if (call.actorId !== call.ownerId) {
        throw new HTTPException(403, { message: 'Only the invited person answers.' });
      }
      if (!tool.confirmed) throw new NeedsError('send', ANSWER);
      return { entity: await service.respond(call.ownerId, id, answer, occurrence) };
    },
  };
}
