import type { ToolContext, TypeProvider } from '@ismou-workspace/app-server';
import {
  AddContactSchema,
  ChangeContactSchema,
  ContactInputSchema,
  ContactStarSchema,
  contactInputOf,
} from '@ismou-workspace/contacts-contracts';
import type { ToolResult } from '@ismou-workspace/contracts';
import { NeedsError } from '@ismou-workspace/server-kit';
import { z } from 'zod';
import type { DavContactService } from './dav-contact.service';

const FOR_GOOD = 'The server keeps no copy of a deleted contact: agree to go on.';

/** The target of a tool of `target: "entity"`: the platform checked there is one. */
const targetOf = ({ entityId }: ToolContext) => entityId as string;

/**
 * The tools of `contacts.contact`: each answers the contact and the call that takes it back. A
 * deletion has none, so it asks first and there is no `restore`.
 */
export function createDavContactTools(
  service: DavContactService,
): NonNullable<TypeProvider['tools']> {
  return {
    async add(call, { input }): Promise<ToolResult> {
      const fields = ContactInputSchema.parse(AddContactSchema.parse(input));
      const entity = await service.create(call, fields);
      return { entity, undo: { tool: 'remove', entity: entity.id, input: {} } };
    },

    async change(call, tool): Promise<ToolResult> {
      const id = targetOf(tool);
      const patch = ChangeContactSchema.parse(tool.input);
      const before = contactInputOf(await service.dataOf(call.ownerId, id));
      const entity = await service.update(call, id, patch);
      const old = Object.fromEntries(
        Object.keys(patch).map((key) => [key, before[key as keyof typeof before] ?? null]),
      );
      return {
        entity,
        undo: { tool: 'change', entity: id, input: z.record(z.string(), z.json()).parse(old) },
      };
    },

    async favorite(call, tool): Promise<ToolResult> {
      const id = targetOf(tool);
      const { favorite } = ContactStarSchema.parse(tool.input);
      const was = await service.star(call, id, favorite);
      return {
        entity: await service.read(call, id),
        undo: { tool: 'favorite', entity: id, input: { favorite: was } },
      };
    },

    async remove(call, tool): Promise<ToolResult> {
      if (!tool.confirmed) throw new NeedsError('destroy', FOR_GOOD);
      await service.remove(call.ownerId, targetOf(tool));
      return {};
    },
  };
}
