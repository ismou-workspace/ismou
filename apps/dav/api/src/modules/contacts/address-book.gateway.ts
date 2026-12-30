import { randomUUID } from 'node:crypto';
import type { DavEntry } from '../connections/dav.client';
import type { DavConnection } from '../connections/dav-connection.repository';
import type { DavConnectionService } from '../connections/dav-connection.service';
import { DavFailure } from '../connections/dav-errors';
import { childNames, textOf } from '../connections/dav-props';
import type { CollectionCache, CollectionRequest } from '../sync/collection-cache';
import type { CollectionWatch } from '../sync/collection-watch.job';
import { type Card, readCard } from './vcard.mapper';

/* The address books of a connection, and their cards. */

export interface AddressBook {
  url: string;
  name: string;
  writable: boolean;
}

export interface CardObject {
  href: string;
  etag: string;
  /** The card as the server holds it, and as a contact. */
  text: string;
  card: Card;
}

const CARD_TYPE = 'text/vcard; charset=utf-8';

const canWrite = (entry: DavEntry) => {
  const set = entry.props.currentUserPrivilegeSet as { privilege?: unknown } | undefined;
  // A server that doesn't say lets writes through: it refuses them itself.
  if (!set) return true;
  return [set.privilege]
    .flat()
    .some((privilege) =>
      childNames(privilege).some((name) => ['writeContent', 'write', 'all'].includes(name)),
    );
};

export interface AddressBookGatewayOptions {
  connections: DavConnectionService;
  cache: CollectionCache;
  watch: CollectionWatch;
  /** Told which cards changed elsewhere. */
  changedElsewhere: (connection: DavConnection, book: string, hrefs: readonly string[]) => void;
}

export function createAddressBookGateway({
  connections,
  cache,
  watch,
  changedElsewhere,
}: AddressBookGatewayOptions) {
  const keyOf = (connection: DavConnection, book: string) => `${connection.id} ${book}`;

  function request(
    connection: DavConnection,
    book: string,
  ): CollectionRequest<{ text: string; card: Card }> {
    return {
      key: keyOf(connection, book),
      client: connections.client(connection),
      url: book,
      kind: 'address-book',
      parse: (text) => {
        const card = readCard(text);
        return card && !card.isGroup ? { text, card } : undefined;
      },
    };
  }

  async function books(connection: DavConnection & { home: string }): Promise<AddressBook[]> {
    const client = connections.client(connection);
    const entries = await client.propfind(
      connection.home,
      ['d:resourcetype', 'd:displayname', 'd:current-user-privilege-set'],
      '1',
    );
    return entries
      .filter((entry) => childNames(entry.props.resourcetype).includes('addressbook'))
      .map((entry) => ({
        url: entry.href,
        name: textOf(entry.props.displayname) ?? '',
        writable: canWrite(entry),
      }));
  }

  /** The cards of one address book, watched for a while. */
  async function cardsOf(connection: DavConnection, book: string): Promise<CardObject[]> {
    const { objects } = await cache.get(request(connection, book));
    watch.note(keyOf(connection, book), {
      request: () => request(connection, book),
      report: (hrefs) => changedElsewhere(connection, book, hrefs),
    });
    return [...objects].map(([href, { etag, value }]) => ({ href, etag, ...value }));
  }

  return {
    books,
    cardsOf,

    /** One card, `undefined` when the server has it no more. */
    async card(connection: DavConnection, href: string): Promise<CardObject | undefined> {
      const book = new URL('.', href).href;
      const found = (await cardsOf(connection, book)).find((card) => card.href === href);
      return found;
    },

    /** The book a new contact goes in: "contacts" where there is one, else the first writable. */
    async defaultBook(connection: DavConnection & { home: string }): Promise<AddressBook> {
      const writable = (await books(connection)).filter((book) => book.writable);
      const found =
        writable.find((book) => /\/contacts\/$/.test(new URL(book.url).pathname)) ?? writable[0];
      if (!found) throw new DavFailure(403, 'No address book can be written.');
      return found;
    },

    /** A new card: never over another. */
    async create(connection: DavConnection, book: string, text: (uid: string) => string) {
      const uid = randomUUID();
      const href = new URL(`${uid}.vcf`, book).href;
      await connections.client(connection).ask(href, {
        method: 'PUT',
        headers: { 'content-type': CARD_TYPE, 'if-none-match': '*' },
        body: text(uid),
      });
      cache.touched(keyOf(connection, book));
      return href;
    },

    /** Writes over the card only if it is still the one read. */
    async replace(connection: DavConnection, { href, etag }: CardObject, text: string) {
      await connections.client(connection).ask(href, {
        method: 'PUT',
        headers: { 'content-type': CARD_TYPE, ...(etag && { 'if-match': etag }) },
        body: text,
      });
      cache.touched(keyOf(connection, new URL('.', href).href));
    },

    async remove(connection: DavConnection, { href, etag }: CardObject) {
      await connections.client(connection).ask(href, {
        method: 'DELETE',
        headers: { ...(etag && { 'if-match': etag }) },
      });
      cache.touched(keyOf(connection, new URL('.', href).href));
    },
  };
}

export type AddressBookGateway = ReturnType<typeof createAddressBookGateway>;
