import type { InvitationState, MailInvitation } from '@ismou-workspace/mail-contracts';
import type { EventObject, Reader } from '../events/ical.mapper';
import { eventData } from '../events/ical.mapper';
import type { ReceivedMessage } from './received';

/* How a received message stands against the object a server holds of its `UID`: pure. */

export interface Held {
  object: EventObject;
  /** The connection's account: its own addresses and calendar colour. */
  reader: Reader;
}

type ReadEvent = EventObject['overrides'][number];

/** The series (or the lone occurrence), and the occurrence the message is about. */
export function partsOf({ object }: Held, recurrenceId: string | null) {
  const exception = recurrenceId
    ? object.overrides.find(
        (event) => Date.parse(event.recurrenceId ?? '') === Date.parse(recurrenceId),
      )
    : undefined;
  const current: ReadEvent | undefined = exception ?? object.master ?? object.overrides[0];
  return { exception, current };
}

export interface Standing {
  state: InvitationState;
  /** Whether the account may answer it. */
  answerable: boolean;
}

export interface StandingContext {
  mail: MailInvitation;
  /** The addresses of the server's account, or of every one when none holds the event. */
  accounts: ReadonlySet<string>;
  held: Held | undefined;
}

export function standingOf(
  { method, primary, count }: ReceivedMessage,
  { mail, accounts, held }: StandingContext,
): Standing {
  const { recurrenceId } = primary;
  const { exception, current } = held
    ? partsOf(held, recurrenceId)
    : { exception: undefined, current: undefined };
  const self = current?.event.guests.find(({ address }) => address && accounts.has(address));
  const organizer = current?.organizer?.address ?? primary.organizer?.address ?? null;
  const own = !!current?.organizer && accounts.has(current.organizer.address);
  const invited =
    !!self || primary.event.guests.some(({ address }) => address && accounts.has(address));
  const removed =
    !!current?.cancelled ||
    (!!recurrenceId &&
      !exception &&
      !!held?.object.master?.event.exceptions.some(
        (start) => Date.parse(start) === Date.parse(recurrenceId),
      ));
  const later = current ? primary.sequence - current.sequence : 0;

  const statusOf = (): InvitationState['status'] => {
    if (method === 'REPLY') return current ? 'applied' : 'outdated';
    if (method === 'CANCEL') return later < 0 ? 'outdated' : 'cancelled';
    if (!current) return 'new';
    if (own) return 'current';
    if (removed) return 'cancelled';
    if (later !== 0) return later < 0 ? 'outdated' : 'changed';
    if (self?.answer !== 'needs-action') return 'current';
    return primary.sequence > 0 ? 'changed' : 'new';
  };
  const status = statusOf();

  // The server's event is what an answer goes to: it is what the card shows, unless the message
  // is ahead of it or about an occurrence the server holds no component of.
  const lone = !!recurrenceId && !exception;
  const kept = held && current?.event.start ? eventData(current, held.reader) : undefined;
  const said = kept && later <= 0 && !lone ? kept : primary.event;

  const from = mail.from?.toLowerCase() ?? null;
  const replier = method === 'REPLY' ? primary.event.guests[0] : undefined;
  let senderOk: boolean;
  if (from === null) senderOk = false;
  else if (method === 'REPLY') {
    senderOk = primary.event.guests.length === 1 && replier?.address === from;
  } else if (own) senderOk = mail.addresses.some((address) => address.toLowerCase() === from);
  else {
    senderOk =
      from === organizer ||
      (primary.organizer?.address === organizer && from === primary.organizer?.sentBy);
  }

  const by = (said === kept ? current?.organizer : primary.organizer) ?? primary.organizer;
  const state: InvitationState = {
    // Only what the server holds can be answered: otherwise whoever else keeps calendars
    // comes first.
    known: !!current && (method === 'REPLY' ? own : invited),
    method,
    status,
    title: said.title || kept?.title || '',
    start: said.start || null,
    end: said.end || null,
    allDay: said.allDay,
    timeZone: said.timeZone,
    location: said.location,
    repeats: !!held?.object.master?.event.recurrence || primary.event.recurrence !== null,
    count,
    organizer: by ? (by.name ?? by.address) : organizer,
    guests: said.guests.map(({ name, address }) => name ?? address ?? ''),
    answer: replier
      ? replier.answer
      : current
        ? (self?.answer ?? null)
        : invited
          ? 'needs-action'
          : null,
    replier: replier ? (replier.name ?? replier.address) : null,
    warning: !senderOk ? 'sender' : mail.authenticated ? null : 'unverified',
    url: null,
  };
  return {
    state,
    answerable:
      method === 'REQUEST' && senderOk && !own && status !== 'outdated' && status !== 'cancelled',
  };
}

/** Nothing to show: no calendar could be read, or no server's to show it against. */
export const unreadableState = (): InvitationState => ({
  known: false,
  method: 'REQUEST',
  status: 'unreadable',
  title: '',
  start: null,
  end: null,
  allDay: false,
  timeZone: null,
  location: null,
  repeats: false,
  count: 1,
  organizer: null,
  guests: [],
  answer: null,
  replier: null,
  warning: null,
  url: null,
});
