import type { Providers, TypeProvider } from '@ismou-workspace/app-server';
import {
  CONTACT_OPERATIONS,
  CONTACT_TYPE_ID,
  type Contact,
  ContactInputSchema,
  ContactListParamsSchema,
  ContactPatchSchema,
  ContactStarSchema,
  contactSearchRank,
} from '@ismou-workspace/contacts-contracts';
import type { ProviderEntity } from '@ismou-workspace/contracts';
import { HTTPException } from 'hono/http-exception';
import type { DavSources } from '../connections/dav-sources';
import { done, operationBody, parseInput, parseOrRefuse } from '../providing/provider-input';
import type { DavContactService } from './dav-contact.service';
import { createDavContactTools } from './dav-contact-tools';

export interface DavContactProvidersOptions {
  service: DavContactService;
  sources: DavSources;
}

/** Without a search, by name; with one, those whose names match first. */
function found(contacts: readonly ProviderEntity[], search: string | undefined, limit?: number) {
  return contacts
    .flatMap((entity) => {
      const data = entity.data as Contact;
      const rank = search ? contactSearchRank(data, search) : 0;
      return rank === undefined ? [] : [{ entity, rank, name: data.fullName }];
    })
    .sort((left, right) => left.rank - right.rank || left.name.localeCompare(right.name))
    .slice(0, limit)
    .map(({ entity }) => entity);
}

/**
 * The cards of every address book of the account's connections, as `contacts.contact`. Their
 * photos stay in the cards (no `photo` or `avatar`), and a server keeps no trash of them.
 */
export function createDavContactProviders({
  service,
  sources,
}: DavContactProvidersOptions): Providers {
  const provider: TypeProvider = {
    async list(call, params) {
      const { search, limit } = parseOrRefuse(ContactListParamsSchema, params);
      const { within } = call;
      if (within) {
        if (within.type !== CONTACT_TYPE_ID) return [];
        // A shared contact: itself only, while it still exists.
        const contact = await service.read(call, within.id).catch((error: unknown) => {
          if (error instanceof HTTPException && error.status === 404) return undefined;
          throw error;
        });
        return found(contact ? [contact] : [], search || undefined, limit);
      }
      return found(await service.list(call), search || undefined, limit);
    },

    read: (call, contactId) => service.read(call, contactId),

    async create(call, _parentId, input) {
      return service.create(call, await parseInput(ContactInputSchema, input));
    },

    async update(call, contactId, { input }) {
      // A contact has no parent: there is nothing to move it to.
      if (!input) return service.read(call, contactId);
      return service.update(call, contactId, await parseInput(ContactPatchSchema, input));
    },

    delete: ({ ownerId }, contactId) => service.remove(ownerId, contactId),

    operations: {
      [CONTACT_OPERATIONS.star]: async (call, contactId, request) => {
        const { favorite } = await operationBody(ContactStarSchema, request);
        await service.star(call, contactId, favorite);
        return done();
      },
    },

    tools: createDavContactTools(service),

    active: sources.active,
    writable: sources.writable,
    places: (call) => sources.places(call),
  };

  return { [CONTACT_TYPE_ID]: provider };
}
