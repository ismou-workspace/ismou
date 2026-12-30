import { TZDate } from '@date-fns/tz';
import type { CalendarEvent } from '@ismou-workspace/calendar-contracts';
import { icsOf, type ReadIcsEvent, readIcs } from '@ismou-workspace/calendar-contracts/ics';
import ICAL from 'ical.js';

/*
 * One calendar object is one event, or a series with its changed occurrences. Reading it is the
 * type package's hardened reader; writing changes only what the platform knows, so that alarms
 * and what other programs wrote stay.
 */

export interface EventObject {
  uid: string;
  /** The event, or the series; a file holding changed occurrences alone has none. */
  master: ReadIcsEvent | undefined;
  overrides: ReadIcsEvent[];
  /** The object as the server holds it. */
  text: string;
  /** The raw `RRULE`, `RDATE` and `EXDATE` lines of a series whose rule can't be said. */
  rules: string[];
}

/** Rules are read by us: `ical.js` would expand or refuse them. */
const hidden = (text: string) => text.replace(/^RRULE(?=[;:])/gim, 'X-ISMOU-RRULE');
const shown = (text: string) => text.replace(/^X-ISMOU-RRULE/gm, 'RRULE');

type Jcal = [string, [string, Record<string, unknown>, string, ...unknown[]][], Jcal[]];

const parseCalendar = (text: string): Jcal => ICAL.parse(hidden(text)) as unknown as Jcal;

const events = (calendar: Jcal) => calendar[2].filter(([name]) => name === 'vevent');

/** The lines of a master's rule, as written. */
function rulesOf(text: string): string[] {
  const master = events(parseCalendar(text)).find(
    ([, properties]) => !properties.some(([name]) => name === 'recurrence-id'),
  );
  return (master?.[1] ?? []).flatMap(([name, params, , ...values]) => {
    if (!['x-ismou-rrule', 'rdate', 'exdate'].includes(name)) return [];
    const tzid = typeof params.tzid === 'string' ? `;TZID=${params.tzid}` : '';
    const kind = name === 'x-ismou-rrule' ? 'RRULE' : name.toUpperCase();
    return [`${kind}${tzid}:${values.map(String).join(',')}`];
  });
}

/** An object's events; `undefined` for one that can't be read or holds none. */
export function readObject(text: string, timeZone: string): EventObject | undefined {
  const read = readIcs(text, { timeZone, as: 'import' });
  if (!read.readable || read.events.length === 0) return undefined;
  const uid = read.events[0]?.uid ?? '';
  const own = read.events.filter((event) => event.uid === uid);
  const master = own.find(({ recurrenceId }) => recurrenceId === null);
  const overrides = own.filter(({ recurrenceId }) => recurrenceId !== null);
  let rules: string[] = [];
  if (master?.simplified) {
    try {
      rules = rulesOf(text);
    } catch {
      rules = [];
    }
  }
  return { uid, master, overrides, text, rules };
}

export interface Reader {
  ownerId: string;
  /** The account's own addresses, lower case: neither guests nor organizers. */
  addresses: ReadonlySet<string>;
  color: CalendarEvent['color'];
}

/** A read event as the platform's. */
export function eventData(
  { event, organizer }: ReadIcsEvent,
  { ownerId, addresses, color }: Reader,
  series: CalendarEvent['series'] = null,
): CalendarEvent {
  const mine = event.guests.find(({ address }) => address && addresses.has(address));
  const invited =
    organizer && !addresses.has(organizer.address) && mine
      ? { organizer: { name: organizer.name, address: organizer.address }, answer: mine.answer }
      : { organizer: null, answer: null };
  return {
    title: event.title,
    description: event.description,
    location: event.location,
    allDay: event.allDay,
    start: event.start ?? '',
    end: event.end ?? '',
    timeZone: event.timeZone,
    recurrence: event.recurrence,
    exceptions: event.exceptions,
    guests: event.guests.filter(({ address }) => !address || !addresses.has(address)),
    series,
    color,
    // The server's own alarms stay in the object; the bridge reminds of nothing.
    reminder: null,
    ...invited,
    untold: false,
    createdBy: { accountId: ownerId, appId: 'dav' },
  };
}

/** What the platform writes of an event: the rest of its component stays. */
const REPLACED = new Set([
  'uid',
  'dtstamp',
  'dtstart',
  'dtend',
  'duration',
  'summary',
  'description',
  'location',
  'attendee',
  'organizer',
  'recurrence-id',
  'status',
  'last-modified',
  'sequence',
]);
const RULE = new Set(['rrule', 'x-ismou-rrule', 'rdate', 'exdate']);

export interface ObjectToWrite {
  uid: string;
  master: CalendarEvent | undefined;
  /** The changed occurrences, each with the start it replaces in `series.start`. */
  overrides: CalendarEvent[];
  /** The account's addresses: their attendee lines are kept as they are. */
  addresses: ReadonlySet<string>;
  /** The series' rule stays as written (it can't be said); starts removed from it or put back. */
  keptRule?: { removed: string[]; restored: string[] } | undefined;
  /** The account's address, for the server to send invitations from. */
  organizer?: string | undefined;
  /** The account's answer to an invitation: on one `occurrence`, or the series whole (`0`). */
  answer?: { occurrence: number; partstat: string } | undefined;
  /** Raised when times or the rule change. */
  sequence?: number | undefined;
}

type Property = Jcal[1][number];

const addressIn = ([, , , value]: Property) =>
  String(value)
    .replace(/^mailto:/i, '')
    .toLowerCase();

/**
 * Who is invited, as written: a guest kept stays as the object had them (their answer, what the
 * server noted), and so do the account's own lines.
 */
function attendeesOf(
  generated: readonly Property[],
  old: readonly Property[],
  addresses: ReadonlySet<string>,
): Property[] {
  const before = new Map(old.map((line) => [addressIn(line), line]));
  const own = old.filter((line) => addresses.has(addressIn(line)));
  const guests = generated.map((line) => {
    const known = before.get(addressIn(line));
    if (!known) return line;
    const [name, params, ...rest] = known;
    const cn = line[1].cn;
    return [name, { ...params, ...(cn !== undefined && { cn }) }, ...rest] as Property;
  });
  return [...own, ...guests.filter((line) => !addresses.has(addressIn(line)))];
}

const instantOf = (value: unknown, tzid: unknown, timeZone: string): number => {
  const text = String(value);
  if (text.endsWith('Z')) return Date.parse(text);
  const [year = 1970, month = 1, day = 1, hour = 0, minute = 0, second = 0] = text
    .split(/[-T:]/)
    .map(Number);
  const zone = typeof tzid === 'string' && isZone(tzid) ? tzid : timeZone;
  return new TZDate(year, month - 1, day, hour, minute, second, zone).getTime();
};

function isZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** Which occurrence a component replaces (`0`: the event or the series). */
function occurrenceOf([, properties]: Jcal, timeZone: string): number {
  const found = properties.find(([name]) => name === 'recurrence-id');
  return found ? instantOf(found[3], found[1].tzid, timeZone) : 0;
}

/** The new text of an object: `original`'s components with what the platform writes replaced. */
export function writeObject(
  original: string | undefined,
  { uid, master, overrides, addresses, keptRule, organizer, answer, sequence }: ObjectToWrite,
): string {
  const items = [
    ...(master ? [{ id: 'x', event: master, uid, updatedAt: new Date().toISOString() }] : []),
    ...overrides.map((event, index) => ({
      id: `o${index}`,
      event: { ...event, recurrence: null, series: { id: 'x', start: event.series?.start ?? '' } },
      uid,
      updatedAt: new Date().toISOString(),
    })),
  ].map((item) => (sequence === undefined ? item : { ...item, sequence }));
  const generated = parseCalendar(icsOf({ name: '' }, items));
  const before = original === undefined ? undefined : parseCalendar(original);
  const timeZone = master?.timeZone ?? overrides[0]?.timeZone ?? 'UTC';
  const known = new Map(
    (before ? events(before) : []).map((part) => [occurrenceOf(part, timeZone), part]),
  );

  const written = events(generated).map((part): Jcal => {
    const occurrence = occurrenceOf(part, timeZone);
    // A newly changed occurrence starts from the series: who is invited, and its alarms.
    const old = known.get(occurrence) ?? known.get(0);
    const properties = old?.[1] ?? [];
    const isSeries = occurrence === 0 && keptRule !== undefined;
    // The organizer's own count stays, unless this write raises it.
    const replaced = (name: string) =>
      REPLACED.has(name) && !(sequence === undefined && name === 'sequence');
    const kept = properties.filter(([name]) => !replaced(name) && (isSeries || !RULE.has(name)));
    const added = part[1].filter(
      ([name]) => !(isSeries && RULE.has(name)) && name !== 'attendee' && name !== 'organizer',
    );
    const invited = attendeesOf(
      part[1].filter(([name]) => name === 'attendee'),
      properties.filter(([name]) => name === 'attendee'),
      addresses,
    ).map((line): Property => {
      const answered = answer && (answer.occurrence === 0 || answer.occurrence === occurrence);
      if (!answered || !addresses.has(addressIn(line))) return line;
      const [name, params, ...rest] = line;
      return [name, { ...params, partstat: answer.partstat }, ...rest] as Property;
    });
    // Who organizes it doesn't change.
    let organizing = properties.filter(([name]) => name === 'organizer');
    if (organizing.length === 0 && invited.length > 0 && organizer) {
      organizing = [['organizer', {}, 'cal-address', `mailto:${organizer}`]];
    }
    const removed = isSeries ? keptRule : undefined;
    const rest = removed
      ? kept.flatMap((line): Property[] => {
          if (line[0] !== 'exdate') return [line];
          const [name, params, type, ...values] = line;
          const left = values.filter(
            (value) =>
              !removed.restored.some(
                (start) => Date.parse(start) === instantOf(value, params.tzid, timeZone),
              ),
          );
          return left.length > 0 ? [[name, params, type, ...left]] : [];
        })
      : kept;
    const extra = (removed?.removed ?? []).map(
      (start): Property => [
        'exdate',
        {},
        'date-time',
        `${new Date(start).toISOString().slice(0, 19)}Z`,
      ],
    );
    // Alarms stay.
    return ['vevent', [...added, ...organizing, ...invited, ...rest, ...extra], old?.[2] ?? []];
  });

  const zones = new Map(
    [...(before?.[2] ?? []), ...generated[2]]
      .filter(([name]) => name === 'vtimezone')
      .map((zone) => [String(zone[1].find(([name]) => name === 'tzid')?.[3]), zone]),
  );
  const others = (before?.[2] ?? []).filter(([name]) => name !== 'vevent' && name !== 'vtimezone');
  const calendar: Jcal = [
    'vcalendar',
    before?.[1] ?? generated[1].filter(([name]) => name !== 'x-wr-calname'),
    [...zones.values(), ...written, ...others],
  ];
  return `${shown(ICAL.stringify(calendar as unknown as unknown[]))}\r\n`;
}
