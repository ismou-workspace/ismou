import type { ProviderCall } from '@ismou-workspace/app-server';
import {
  CONTACT_TYPE_ID,
  type Contact,
  type ContactFields,
  type ContactFieldsPatch,
} from '@ismou-workspace/contacts-contracts';
import type { ProviderEntity } from '@ismou-workspace/contracts';
import { HTTPException } from 'hono/http-exception';
import type { DavConnection } from '../connections/dav-connection.repository';
import { notFound } from '../connections/dav-errors';
import { answering, type DavSources } from '../connections/dav-sources';
import type { DavRefRepository } from '../refs/dav-ref.repository';
import type { AddressBook, AddressBookGateway, CardObject } from './address-book.gateway';
import { contactOf, writeCard } from './vcard.mapper';

export interface DavContactServiceOptions {
  sources: DavSources;
  books: AddressBookGateway;
  refs: DavRefRepository;
}

/** The contacts of the account's connections, as operations and tools need them. */
export function createDavContactService({ sources, books, refs }: DavContactServiceOptions) {
  function entityOf(
    connection: DavConnection,
    object: CardObject,
    refId: string,
    call: Pick<ProviderCall, 'ownerId' | 'actorId'>,
    book?: AddressBook,
  ): ProviderEntity {
    const writable = connection.writable && (book?.writable ?? true);
    return {
      id: refId,
      parentId: null,
      url: null,
      createdAt: null,
      updatedAt: null,
      place: connection.id,
      ...(!writable && { writable: false }),
      data: contactOf(object.card, {
        href: object.href,
        ownerId: call.ownerId,
        readerId: call.actorId,
      }),
    };
  }

  const refsFor = (connection: DavConnection, objects: readonly CardObject[]) =>
    refs.ensure(
      connection.id,
      objects.map(({ href, card }) => ({ kind: 'contact', href, serverId: card.uid ?? null })),
    );

  /** What an id names: its connection and card. A 404 once the server has it no more. */
  async function find(ownerId: string, contactId: string) {
    const ref = refs.find(contactId);
    if (ref?.kind !== 'contact') throw notFound();
    const connection = sources.connection(ownerId, ref.connectionId);
    const object = await answering(connection, () => books.card(connection, ref.href));
    if (!object) throw notFound();
    return { connection, object, ref };
  }

  /** A card as written anew: its fields, keeping what else it holds. */
  async function write(
    ownerId: string,
    contactId: string,
    change: (card: CardObject['card']) => { fields: ContactFields; starred: boolean },
  ) {
    const found = await find(ownerId, contactId);
    const { connection, object } = found;
    sources.assertWritable(connection);
    const { card } = object;
    const text = writeCard({ ...change(card), uid: card.uid ?? found.ref.id }, object.text);
    await answering(connection, () => books.replace(connection, object, text));
    return find(ownerId, contactId);
  }

  return {
    find,

    async list(call: ProviderCall): Promise<ProviderEntity[]> {
      return sources.gather(call, async (connection) => {
        const all = await answering(connection, () => books.books(connection));
        const lists = await Promise.all(
          all.map(async (book) => {
            const objects = await answering(connection, () => books.cardsOf(connection, book.url));
            const ids = refsFor(connection, objects);
            return objects.map((object, index) =>
              entityOf(connection, object, ids[index]?.id ?? '', call, book),
            );
          }),
        );
        return lists.flat();
      });
    },

    async read(call: ProviderCall, contactId: string): Promise<ProviderEntity> {
      const { connection, object } = await find(call.ownerId, contactId);
      return entityOf(connection, object, contactId, call);
    },

    async create(call: ProviderCall, fields: ContactFields): Promise<ProviderEntity> {
      const connection = sources.placeFor(call);
      const href = await answering(connection, async () => {
        const book = await books.defaultBook(connection);
        return books.create(connection, book.url, (uid) =>
          writeCard({ fields, starred: false, uid }),
        );
      });
      const object = await answering(connection, () => books.card(connection, href));
      if (!object) throw new HTTPException(502, { message: `${connection.name} didn’t keep it.` });
      const [ref] = refsFor(connection, [object]);
      return entityOf(connection, object, ref?.id ?? '', call);
    },

    async update(call: ProviderCall, contactId: string, patch: ContactFieldsPatch) {
      const changed = Object.fromEntries(
        Object.entries(patch).filter(([, value]) => value !== undefined),
      );
      if (Object.keys(changed).length === 0) return this.read(call, contactId);
      const { connection, object } = await write(call.ownerId, contactId, (card) => ({
        fields: { ...card.fields, ...changed },
        starred: card.starred,
      }));
      return entityOf(connection, object, contactId, call);
    },

    /** The star is the card's: its owner's alone. Whether it was starred before. */
    async star(call: ProviderCall, contactId: string, starred: boolean): Promise<boolean> {
      if (call.actorId !== call.ownerId) {
        throw new HTTPException(403, { message: 'Only its owner can star it on the server.' });
      }
      let before = false;
      await write(call.ownerId, contactId, (card) => {
        before = card.starred;
        return { fields: card.fields, starred };
      });
      return before;
    },

    async remove(ownerId: string, contactId: string): Promise<void> {
      const { connection, object } = await find(ownerId, contactId);
      sources.assertWritable(connection);
      await answering(connection, () => books.remove(connection, object));
      refs.remove(connection.id, object.href);
    },

    /** The fields of a contact as they are now. */
    async dataOf(ownerId: string, contactId: string): Promise<Contact> {
      const { object } = await find(ownerId, contactId);
      return contactOf(object.card, { href: object.href, ownerId, readerId: ownerId });
    },

    type: CONTACT_TYPE_ID,
  };
}

export type DavContactService = ReturnType<typeof createDavContactService>;
