import type { ActionHandler, Handlers } from '@ismou-workspace/app-server';
import type { Reply } from '@ismou-workspace/calendar-contracts';
import { MAIL_INVITATION_ACTIONS, MAIL_INVITATION_TYPE_ID } from '@ismou-workspace/mail-contracts';
import { HTTPException } from 'hono/http-exception';
import type { CalendarGateway } from '../calendars/calendar.gateway';
import { DavFailure } from '../connections/dav-errors';
import type { DavSources } from '../connections/dav-sources';
import type { DavEventService } from '../events/dav-event.service';
import type { EventGateway } from '../events/event.gateway';
import { occurrenceId } from '../events/event-ids';
import type { DavRefRepository } from '../refs/dav-ref.repository';
import { type CoreWithToken, type ReceivedMessage, readInvitation } from './received';
import { type Held, partsOf, type Standing, standingOf, unreadableState } from './state';

export interface InvitationHandlerOptions {
  withToken: CoreWithToken;
  sources: Pick<DavSources, 'of' | 'connection'>;
  calendars: Pick<CalendarGateway, 'list' | 'addresses'>;
  events: Pick<EventGateway, 'all'>;
  service: Pick<DavEventService, 'respond'>;
  refs: Pick<DavRefRepository, 'ensure'>;
}

interface Located extends Held {
  connectionId: string;
  href: string;
}

/** A server that doesn't answer adds nothing. */
const silent = (error: unknown) => {
  if (error instanceof DavFailure || error instanceof HTTPException) return undefined;
  throw error;
};

/**
 * The actions of `mail.invitation` for invitations the servers' calendars hold: shown and
 * answered there, the server telling the organizer. Nothing is copied or filed.
 */
export function createInvitationHandlers({
  withToken,
  sources,
  calendars,
  events,
  service,
  refs,
}: InvitationHandlerOptions): Handlers {
  /** The object of the `UID` among every calendar of the owner's servers. */
  async function find(ownerId: string, { primary }: ReceivedMessage): Promise<Located | undefined> {
    for (const { id } of sources.of(ownerId)) {
      const found = await (async () => {
        const connection = sources.connection(ownerId, id);
        const addresses = await calendars.addresses(connection);
        for (const calendar of await calendars.list(connection)) {
          const objects = await events.all(connection, calendar);
          const match = objects.find(({ object }) => object.uid === primary.uid);
          if (match) {
            return {
              connectionId: id,
              href: match.href,
              object: match.object,
              reader: { ownerId, addresses, color: calendar.color },
            };
          }
        }
        return undefined;
      })().catch(silent);
      if (found) return found;
    }
    return undefined;
  }

  async function addressesOf(ownerId: string): Promise<Set<string>> {
    const all = await Promise.all(
      sources.of(ownerId).map(async ({ id }) => {
        try {
          return await calendars.addresses(sources.connection(ownerId, id));
        } catch (error) {
          silent(error);
          return [];
        }
      }),
    );
    return new Set(all.flatMap((addresses) => [...addresses]));
  }

  async function answerAt(
    ownerId: string,
    { connectionId, href, ...held }: Located,
    { primary }: ReceivedMessage,
    answer: Reply,
  ): Promise<void> {
    const [ref] = refs.ensure(connectionId, [{ kind: 'event', href, serverId: primary.uid }]);
    const refId = ref?.id ?? '';
    const { recurrenceId } = primary;
    const { exception } = partsOf(held, recurrenceId);
    const series = held.object.master;
    const repeats = !!series && (series.event.recurrence !== null || series.simplified);
    await service.respond(
      ownerId,
      exception?.recurrenceId ? occurrenceId(refId, exception.recurrenceId) : refId,
      answer,
      recurrenceId && !exception && repeats ? recurrenceId : undefined,
    );
  }

  const handle =
    (answer?: Reply): ActionHandler =>
    async (call) => {
      const { entity } = call;
      // A share gives the email to read, never its reader's calendar to the sender.
      if (entity.via) {
        throw new HTTPException(403, { message: 'Only the email’s owner acts on it.' });
      }
      const { ownerId } = entity;
      const [first] = sources.of(ownerId);
      const received = first
        ? await readInvitation(withToken, call, first.timeZone ?? 'UTC')
        : undefined;
      const message = received?.message;
      // A file that invites nobody is added by whoever keeps calendars of its own.
      if (!received || !message || message.method === 'PUBLISH') {
        if (answer) throw unanswerable();
        return Response.json(unreadableState());
      }
      const look = async (): Promise<Standing & { held: Located | undefined }> => {
        const held = await find(ownerId, message);
        const accounts = held?.reader.addresses ?? (await addressesOf(ownerId));
        return { ...standingOf(message, { mail: received.mail, accounts, held }), held };
      };
      let found = await look();
      if (answer) {
        if (!found.answerable) throw unanswerable();
        if (!found.held) {
          throw new HTTPException(409, { message: 'No server’s calendar has this invitation.' });
        }
        await answerAt(ownerId, found.held, message, answer);
        found = await look();
      }
      return Response.json(found.state);
    };

  return {
    [MAIL_INVITATION_TYPE_ID]: {
      [MAIL_INVITATION_ACTIONS.look]: handle(),
      [MAIL_INVITATION_ACTIONS.accept]: handle('accepted'),
      [MAIL_INVITATION_ACTIONS.tentative]: handle('tentative'),
      [MAIL_INVITATION_ACTIONS.decline]: handle('declined'),
    },
  };
}

const unanswerable = () =>
  new HTTPException(409, { message: 'This invitation can’t be answered.' });
