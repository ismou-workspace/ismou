import { TZDate } from '@date-fns/tz';
import type { InstantRange } from '@ismou-workspace/calendar-contracts';
import * as rruleExports from 'rrule';
import type { EventObject } from './ical.mapper';

/*
 * A series whose rule the platform can't say (`BYSETPOS`, several rules, added dates): the
 * bridge expands it, as a server's own page does, up to a thousand occurrences.
 */

/*
 * rrule gives bundlers ES modules but Node its UMD build, whose exports Node only sees on the
 * default export.
 */
const rrule: typeof rruleExports =
  'RRule' in rruleExports && rruleExports.RRule
    ? rruleExports
    : (Reflect.get(rruleExports, 'default') as typeof rruleExports);

export const MAX_OCCURRENCES = 1000;

/** Rules finer than a day could run for ever: the first date only. */
const TOO_FINE = /FREQ=(SECONDLY|MINUTELY|HOURLY)/i;

const toWall = (instant: number, timeZone: string) => {
  const at = new TZDate(instant, timeZone);
  return new Date(
    Date.UTC(
      at.getFullYear(),
      at.getMonth(),
      at.getDate(),
      at.getHours(),
      at.getMinutes(),
      at.getSeconds(),
    ),
  );
};

const fromWall = (wall: Date, timeZone: string) =>
  new TZDate(
    wall.getUTCFullYear(),
    wall.getUTCMonth(),
    wall.getUTCDate(),
    wall.getUTCHours(),
    wall.getUTCMinutes(),
    wall.getUTCSeconds(),
    timeZone,
  ).getTime();

/** A date of a rule or a list of dates as a wall-clock time written as UTC. */
function wallOfValue(value: string, timeZone: string): Date {
  const [, year, month, day, hour = '00', minute = '00', second = '00', utc] =
    /^(\d{4})-?(\d{2})-?(\d{2})(?:T(\d{2}):?(\d{2}):?(\d{2})(Z)?)?/.exec(value) ?? [];
  const wall = Date.UTC(+(year ?? 0), +(month ?? 1) - 1, +(day ?? 1), +hour, +minute, +second);
  return utc ? toWall(wall, timeZone) : new Date(wall);
}

/** The starts of a series' occurrences overlapping the range, removed dates left out. */
export function expandRule(
  { master, rules, overrides }: EventObject,
  { from, to }: InstantRange,
): string[] {
  const event = master?.event;
  if (!event?.start || !event.end) return [];
  const { timeZone } = event;
  const start = Date.parse(event.start);
  const duration = Date.parse(event.end) - start;
  const first = toWall(start, timeZone);
  const set = new rrule.RRuleSet();
  set.rdate(first);
  const removed = new Set(overrides.map(({ recurrenceId }) => Date.parse(recurrenceId ?? '')));
  for (const line of rules) {
    const colon = line.indexOf(':');
    const [kind = ''] = line.slice(0, colon).split(';');
    const value = line.slice(colon + 1);
    if (kind === 'RRULE') {
      if (TOO_FINE.test(value)) continue;
      const until = /UNTIL=([^;]+)/i.exec(value)?.[1];
      try {
        const options = rrule.RRule.parseString(value.replace(/;?UNTIL=[^;]+/i, ''));
        set.rrule(
          new rrule.RRule({
            ...options,
            dtstart: first,
            until: until ? wallOfValue(until, timeZone) : null,
          }),
        );
      } catch {
        // A rule nobody can read says no more dates.
      }
    } else {
      for (const date of value.split(',')) {
        const wall = wallOfValue(date, timeZone);
        if (kind === 'RDATE') set.rdate(wall);
        else removed.add(fromWall(wall, timeZone));
      }
    }
  }
  const windowFrom = toWall(from.getTime() - duration, timeZone);
  const windowTo = toWall(to.getTime(), timeZone);
  const found: string[] = [];
  set.all((wall, index) => {
    if (wall > windowTo || index >= MAX_OCCURRENCES * 10 || found.length >= MAX_OCCURRENCES) {
      return false;
    }
    if (wall >= windowFrom) {
      const instant = fromWall(wall, timeZone);
      if (!removed.has(instant) && instant < to.getTime() && instant + duration > from.getTime()) {
        found.push(new Date(instant).toISOString());
      }
    }
    return true;
  });
  return found;
}
