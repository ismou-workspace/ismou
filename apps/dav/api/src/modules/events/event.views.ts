import {
  type CalendarEvent,
  expandOccurrences,
  type InstantRange,
  isOccurrenceStart,
  MAX_LISTED_OCCURRENCES,
} from '@ismou-workspace/calendar-contracts';
import { occurrenceId } from './event-ids';
import type { EventObject } from './ical.mapper';
import { eventData, type Reader } from './ical.mapper';
import { expandRule } from './recurrence.mapper';

/* An object as the events it stands for: in a range, or by id. */

export interface EventView {
  id: string;
  data: CalendarEvent;
}

const overlaps = (data: Pick<CalendarEvent, 'start' | 'end'>, { from, to }: InstantRange) =>
  Date.parse(data.start) < to.getTime() && Date.parse(data.end) > from.getTime();

/** The series itself: its changed and removed occurrences both its exceptions. */
function seriesData(object: EventObject, reader: Reader): CalendarEvent | undefined {
  const { master, overrides } = object;
  if (!master || master.cancelled || !master.event.start) return undefined;
  const data = eventData(master, reader);
  if (!data.recurrence) return data;
  const changed = overrides.flatMap(({ recurrenceId }) => (recurrenceId ? [recurrenceId] : []));
  return { ...data, exceptions: [...new Set([...data.exceptions, ...changed])] };
}

/** A changed occurrence, as an event of its own. */
function overrideView(
  object: EventObject,
  refId: string,
  reader: Reader,
  recurrenceId: string,
): EventView | undefined {
  const override = object.overrides.find((event) => event.recurrenceId === recurrenceId);
  if (!override || override.cancelled || !override.event.start) return undefined;
  return {
    id: occurrenceId(refId, recurrenceId),
    data: eventData(override, reader, { id: refId, start: recurrenceId }),
  };
}

/** One occurrence of a series whose rule can't be said: the series' event at another time. */
function occurrenceView(series: CalendarEvent, refId: string, start: string): EventView {
  const length = Date.parse(series.end) - Date.parse(series.start);
  return {
    id: occurrenceId(refId, start),
    data: {
      ...series,
      start,
      end: new Date(Date.parse(start) + length).toISOString(),
      recurrence: null,
      exceptions: [],
      series: { id: refId, start },
    },
  };
}

/** What the object holds within the range. */
export function viewsIn(
  object: EventObject,
  refId: string,
  reader: Reader,
  range: InstantRange,
): EventView[] {
  const views: EventView[] = [];
  const series = seriesData(object, reader);
  if (series) {
    if (object.master?.simplified) {
      for (const start of expandRule(object, range)) {
        views.push(occurrenceView(series, refId, start));
      }
    } else if (series.recurrence) {
      const starts = expandOccurrences(series, range).map(({ start }) => start.toISOString());
      if (starts.length > 0) {
        views.push({
          id: refId,
          data: { ...series, occurrences: starts.slice(0, MAX_LISTED_OCCURRENCES) },
        });
      }
    } else if (overlaps(series, range)) {
      views.push({ id: refId, data: series });
    }
  }
  for (const { recurrenceId } of object.overrides) {
    const view = recurrenceId ? overrideView(object, refId, reader, recurrenceId) : undefined;
    if (view && overlaps(view.data, range)) views.push(view);
  }
  return views;
}

/** The object's events whole, for looking through them. */
export function wholeViews(object: EventObject, refId: string, reader: Reader): EventView[] {
  const series = seriesData(object, reader);
  const changed = object.overrides.flatMap(({ recurrenceId }) =>
    recurrenceId ? (overrideView(object, refId, reader, recurrenceId) ?? []) : [],
  );
  return [...(series ? [{ id: refId, data: series }] : []), ...changed];
}

/** The event an id names in the object; `start`: an occurrence's. */
export function viewOf(
  object: EventObject,
  refId: string,
  reader: Reader,
  start: number | undefined,
): EventView | undefined {
  const series = seriesData(object, reader);
  if (start === undefined) return wholeViews(object, refId, reader)[0];
  const changed = object.overrides.find(
    ({ recurrenceId }) => recurrenceId && Date.parse(recurrenceId) === start,
  );
  if (changed?.recurrenceId) return overrideView(object, refId, reader, changed.recurrenceId);
  if (!series) return undefined;
  const instant = new Date(start).toISOString();
  const there = object.master?.simplified
    ? expandRule(object, { from: new Date(start), to: new Date(start + 1) }).includes(instant)
    : series.recurrence !== null && isOccurrenceStart(series, new Date(start));
  return there ? occurrenceView(series, refId, instant) : undefined;
}
