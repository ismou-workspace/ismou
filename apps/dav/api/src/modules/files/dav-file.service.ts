import type { ProviderCall } from '@ismou-workspace/app-server';
import { MAX_STORED_FILE_BYTES, type ProviderEntity } from '@ismou-workspace/contracts';
import {
  DRIVE_FILES_DEFAULT_LIMIT,
  DRIVE_ITEM_TYPE_ID,
  DRIVE_SEARCH_DEFAULT_LIMIT,
  type DriveItemListParamsSchema,
  driveItemFamily,
} from '@ismou-workspace/drive-contracts';
import { uploadTooLarge } from '@ismou-workspace/server-kit';
import { HTTPException } from 'hono/http-exception';
import type { z } from 'zod';
import type { DavConnection } from '../connections/dav-connection.repository';
import { DavFailure, isDavFailure, notFound } from '../connections/dav-errors';
import { answering, type DavSources } from '../connections/dav-sources';
import type { DavRef, DavRefRepository } from '../refs/dav-ref.repository';
import {
  canonicalHref,
  childHref,
  comparable,
  type DavFile,
  fileEntityOf,
  freeNameOf,
  nameOfHref,
  parentHref,
  type Trashed,
} from './dav-file.mapper';
import { type FileGateway, FOLDER_TRASH, nextcloudOf } from './file.gateway';
import type { TrashBackend, TrashedFile } from './trash-backends';

/* What the files of the account's connections give, and what changes them. */

type ListParams = z.output<typeof DriveItemListParamsSchema>;
type Connection = DavConnection & { home: string };

/** Another upload may take a name between the looking and the writing. */
const NAME_ATTEMPTS = 3;

export interface Item {
  connection: Connection;
  ref: DavRef;
  file: DavFile;
}

export interface Move {
  item: string;
  from: string | null;
  to: string | null;
}

export interface DavFileServiceOptions {
  sources: DavSources;
  gateway: FileGateway;
  refs: DavRefRepository;
  trashOf: (connection: DavConnection) => TrashBackend;
}

const nameTaken = (name: string) =>
  new HTTPException(409, { message: `An item named “${name}” is already there.` });

const outOfReach = () => new HTTPException(404, { message: 'Not found.' });

export function createDavFileService({ sources, gateway, refs, trashOf }: DavFileServiceOptions) {
  const homeOf = (connection: Connection) => canonicalHref(connection.home);

  const isTrashedHref = (connection: Connection, href: string) =>
    href.startsWith(`${homeOf(connection)}${FOLDER_TRASH}/`) || href.includes('/trashbin/');

  const refFor = (connection: DavConnection, file: DavFile) => {
    const [ref] = refs.ensure(connection.id, [
      { kind: 'file', href: file.href, serverId: file.fileId },
    ]);
    return ref as DavRef;
  };

  /** The id of the folder holding an address; `null` at the top. */
  function parentIdOf(connection: Connection, href: string): string | null {
    const parent = parentHref(href);
    if (parent === homeOf(connection) || !parent.startsWith(homeOf(connection))) return null;
    const [ref] = refs.ensure(connection.id, [{ kind: 'file', href: parent }]);
    return ref?.id ?? null;
  }

  /** Where Nextcloud shows it. */
  function urlOf(connection: DavConnection, file: DavFile): string | null {
    const nextcloud = nextcloudOf(connection);
    return nextcloud && file.fileId
      ? `${nextcloud.base}/index.php/f/${encodeURIComponent(file.fileId)}`
      : null;
  }

  function entityOf(
    connection: Connection,
    file: DavFile,
    ownerId: string,
    { id, trashed, inTrash }: { id?: string; trashed?: Trashed; inTrash?: boolean } = {},
  ): ProviderEntity {
    return fileEntityOf(file, {
      ownerId,
      placeId: connection.id,
      id: id ?? refFor(connection, file).id,
      parentId: trashed ? null : parentIdOf(connection, file.href),
      url: urlOf(connection, file),
      writable: connection.writable,
      trashed,
      inTrash,
    });
  }

  /**
   * What an address holds now. A `404` is the item being gone only once the folder above it
   * answers; on Nextcloud it may have moved, found by its file id.
   */
  async function statRef(connection: Connection, ref: DavRef): Promise<DavFile> {
    try {
      return await gateway.stat(connection, ref.href);
    } catch (error) {
      if (!isDavFailure(error, 404)) throw error;
      const [moved] = ref.serverId
        ? await gateway.search(connection, { fileId: ref.serverId, limit: 1 })
        : [];
      if (moved) {
        refs.move(connection.id, ref.href, moved.href);
        return moved;
      }
      await gateway.stat(connection, parentHref(ref.href)).catch((failure: unknown) => {
        // The folder is gone too: so is what it held. Anything else is the server failing.
        if (!isDavFailure(failure, 404)) throw new DavFailure(502, 'The server isn’t answering.');
      });
      throw notFound();
    }
  }

  /** The item an id names, within the call's share. */
  async function item(call: ProviderCall, itemId: string): Promise<Item> {
    const ref = refs.find(itemId);
    if (ref?.kind !== 'file') throw notFound();
    const connection = sources.connection(call.ownerId, ref.connectionId);
    reach(call, connection, ref.href);
    const file = await answering(connection, () => statRef(connection, ref));
    return { connection, ref: refs.find(itemId) ?? ref, file };
  }

  /** Refuses what a call through a share doesn't reach. */
  function reach({ within }: ProviderCall, connection: Connection, href: string): void {
    if (!within) return;
    const shared = refs.find(within.id);
    if (!shared || shared.connectionId !== connection.id || !href.startsWith(shared.href)) {
      throw outOfReach();
    }
  }

  async function live(call: ProviderCall, itemId: string): Promise<Item> {
    const found = await item(call, itemId);
    if (isTrashedHref(found.connection, found.file.href)) {
      throw new HTTPException(409, { message: `“${found.file.name}” is in the trash.` });
    }
    return found;
  }

  async function writable(call: ProviderCall, itemId: string): Promise<Item> {
    const found = await live(call, itemId);
    sources.assertWritable(found.connection);
    return found;
  }

  /** The folder something goes in (`null`: the top, the owner's alone). */
  async function folderOf(
    call: ProviderCall,
    connection: Connection,
    folderId: string | null,
  ): Promise<string> {
    if (folderId === null) {
      if (call.within) throw outOfReach();
      return homeOf(connection);
    }
    const found = await live(call, folderId);
    if (found.connection.id !== connection.id) {
      throw new HTTPException(400, { message: 'Items move within one server.' });
    }
    if (!found.file.folder) {
      throw new HTTPException(400, { message: 'Items go in a folder outside the trash.' });
    }
    return found.file.href;
  }

  /** Where a new item goes: the connection of the folder, or the place asked. */
  async function destination(call: ProviderCall, parentId: string | null) {
    if (parentId === null) {
      const connection = sources.placeFor(call);
      return { connection, folder: await folderOf(call, connection, null) };
    }
    const found = await writable(call, parentId);
    return {
      connection: found.connection,
      folder: await folderOf(call, found.connection, parentId),
    };
  }

  const children = (connection: Connection, folder: string) =>
    answering(connection, () => gateway.children(connection, folder));

  async function takenName(connection: Connection, folder: string, name: string, except?: string) {
    return (await children(connection, folder)).find(
      (other) => other.href !== except && comparable(other.name) === comparable(name),
    );
  }

  /** What was just made, as it is now. */
  const made = async (connection: Connection, href: string) => ({
    connection,
    file: await answering(connection, () => gateway.stat(connection, href)),
  });

  /** The entries of every trash the call may see. */
  async function trashed(call: ProviderCall): Promise<ProviderEntity[]> {
    return sources.gather(call, async (connection) => {
      // A read-only connection has no trash.
      if (!connection.writable) return [];
      const entries = await answering(connection, () => trashOf(connection).list(connection));
      return entries.map((entry) =>
        entityOf(connection, entry.file, call.ownerId, {
          id: entry.ref.id,
          trashed: entry.trashed,
        }),
      );
    });
  }

  /** Files by name, date or size, of the families asked; for Nextcloud alone. */
  async function recent(call: ProviderCall, params: ListParams): Promise<ProviderEntity[]> {
    const { search: words, families, sort, before } = params;
    const limit = params.limit ?? (words ? DRIVE_SEARCH_DEFAULT_LIMIT : DRIVE_FILES_DEFAULT_LIMIT);
    const found = await sources.gather(call, async (connection) => {
      const files = await answering(connection, () =>
        gateway.search(connection, { ...(words && { words }), limit: limit * (families ? 5 : 1) }),
      );
      return files
        .filter(
          (file) =>
            (words || !file.folder) &&
            (!families?.length ||
              families.includes(
                driveItemFamily({
                  kind: file.folder ? 'folder' : 'file',
                  name: file.name,
                  contentType: file.contentType,
                }),
              )) &&
            (!before || sort !== 'updated' || (file.modified?.getTime() ?? 0) < Date.parse(before)),
        )
        .filter((file) => !call.within || isBelow(call, connection, file.href))
        .map((file) => entityOf(connection, file, call.ownerId));
    });
    const data = (entity: ProviderEntity) => entity.data as { name: string; size: number | null };
    const updated = (entity: ProviderEntity) => Date.parse(entity.updatedAt ?? '') || 0;
    if (words) {
      const wanted = comparable(words);
      const rank = (entity: ProviderEntity) =>
        comparable(data(entity).name).startsWith(wanted) ? 0 : 1;
      return found.sort((left, right) => rank(left) - rank(right)).slice(0, limit);
    }
    return found
      .sort((left, right) =>
        sort === 'name'
          ? data(left).name.localeCompare(data(right).name)
          : sort === 'size'
            ? (data(right).size ?? 0) - (data(left).size ?? 0)
            : updated(right) - updated(left),
      )
      .slice(0, limit);
  }

  function isBelow(call: ProviderCall, connection: Connection, href: string): boolean {
    try {
      reach(call, connection, href);
      return true;
    } catch {
      return false;
    }
  }

  return {
    item,
    live,
    writable,
    entityOf,
    parentIdOf,
    homeOf,

    /** The entity of an item read by its id. */
    async read(call: ProviderCall, itemId: string): Promise<ProviderEntity> {
      const found = await item(call, itemId);
      const { connection, file } = found;
      if (!isTrashedHref(connection, file.href)) {
        return entityOf(connection, file, call.ownerId, { id: itemId });
      }
      const entries = await answering(connection, () => trashOf(connection).list(connection));
      const entry = entries.find((other) => other.ref.id === itemId);
      return entityOf(connection, file, call.ownerId, {
        id: itemId,
        inTrash: true,
        ...(entry && { trashed: entry.trashed }),
      });
    },

    async list(call: ProviderCall, params: ListParams): Promise<ProviderEntity[]> {
      const { within } = call;
      if (within && within.type !== DRIVE_ITEM_TYPE_ID) return [];
      if (params.search || params.files) return recent(call, params);
      // Who trashed what isn't told: through a share, the trash lists nothing.
      if (params.trashed) return within ? [] : trashed(call);
      const folderId = params.folder ?? (within ? undefined : null);
      if (folderId === undefined) {
        // A shared item alone, while it exists.
        try {
          return [await this.read(call, (within as { id: string }).id)];
        } catch (error) {
          if (error instanceof HTTPException && error.status === 404) return [];
          throw error;
        }
      }
      if (folderId !== null) {
        const found = await live(call, folderId).catch((error: unknown) => {
          if (error instanceof HTTPException && error.status === 404) return undefined;
          throw error;
        });
        if (!found) return [];
        const { connection, file } = found;
        return (await children(connection, file.href)).map((child) =>
          entityOf(connection, child, call.ownerId),
        );
      }
      return sources.gather(call, async (connection) =>
        (await children(connection, homeOf(connection))).map((child) =>
          entityOf(connection, child, call.ownerId),
        ),
      );
    },

    async createFolder(
      call: ProviderCall,
      parentId: string | null,
      name: string,
      ifExists: 'fail' | 'reuse',
    ) {
      const { connection, folder } = await destination(call, parentId);
      const existing = await takenName(connection, folder, name);
      if (existing) {
        if (ifExists !== 'reuse' || !existing.folder) throw nameTaken(name);
        return { connection, file: existing };
      }
      const href = childHref(folder, name, true);
      await answering(connection, () => gateway.makeFolder(connection, href));
      return made(connection, href);
    },

    /** A new file; a name taken in the folder gets a number. */
    async upload(call: ProviderCall, parentId: string | null, file: File) {
      if (file.size > MAX_STORED_FILE_BYTES) throw uploadTooLarge(MAX_STORED_FILE_BYTES);
      const { connection, folder } = await destination(call, parentId);
      for (let attempt = 1; attempt < NAME_ATTEMPTS; attempt += 1) {
        const taken = (await children(connection, folder)).map((other) => other.name);
        const href = childHref(folder, freeNameOf(file.name, taken), false);
        const written = await gateway.put(connection, href, file, { type: file.type }).then(
          () => true,
          (error: unknown) => {
            // Taken meanwhile: the next number.
            if (isDavFailure(error, 412)) return false;
            return answering(connection, () => Promise.reject(error));
          },
        );
        if (written) return made(connection, href);
      }
      throw new HTTPException(409, { message: 'Names keep being taken there: try again.' });
    },

    /** A new version of a file's bytes, only over the one it was read as. */
    async replace(call: ProviderCall, itemId: string, content: File): Promise<void> {
      if (content.size > MAX_STORED_FILE_BYTES) throw uploadTooLarge(MAX_STORED_FILE_BYTES);
      const { connection, file } = await writable(call, itemId);
      if (file.folder) throw new HTTPException(400, { message: 'A folder has no content.' });
      const { etag } = file;
      if (!etag) {
        throw new HTTPException(409, {
          message: `${connection.name} can’t tell versions apart: upload it as a new file.`,
        });
      }
      await answering(connection, () =>
        gateway.put(connection, file.href, content, {
          etag,
          type: file.contentType ?? content.type,
        }),
      );
    },

    /** Renames or moves a live item; `parentId` left out: it stays where it is. */
    async update(
      call: ProviderCall,
      itemId: string,
      change: { name?: string | undefined; parentId?: string | null | undefined },
    ): Promise<{ file: DavFile; connection: Connection; move: Move }> {
      const found = await writable(call, itemId);
      const { connection, file } = found;
      const from = parentIdOf(connection, file.href);
      const folder =
        change.parentId === undefined
          ? parentHref(file.href)
          : await folderOf(call, connection, change.parentId);
      if (file.folder && folder.startsWith(file.href)) {
        throw new HTTPException(400, { message: 'A folder is not moved into itself.' });
      }
      const name = change.name ?? file.name;
      const href = childHref(folder, name, file.folder);
      if (href === file.href) {
        return { file, connection, move: { item: itemId, from, to: from } };
      }
      // A change of case alone is the same file to the server.
      if (await takenName(connection, folder, name, file.href)) throw nameTaken(name);
      await answering(connection, () => gateway.move(connection, file.href, href));
      refs.move(connection.id, file.href, href);
      const moved = await made(connection, href);
      return {
        file: moved.file,
        connection,
        move: { item: itemId, from, to: parentIdOf(connection, href) },
      };
    },

    /** A copy the server makes, with all below it, never into itself. */
    async copy(call: ProviderCall, itemId: string, parentId: string | null): Promise<string> {
      const { connection, file } = await writable(call, itemId);
      const folder = await folderOf(call, connection, parentId);
      if (file.folder && folder.startsWith(file.href)) {
        throw new HTTPException(400, { message: 'A folder is not copied into itself.' });
      }
      const taken = (await children(connection, folder)).map((other) => other.name);
      const href = childHref(folder, freeNameOf(file.name, taken, file.folder), file.folder);
      await answering(connection, () => gateway.copy(connection, file.href, href));
      const copied = await made(connection, href);
      return refFor(connection, copied.file).id;
    },

    async trash(call: ProviderCall, itemId: string): Promise<void> {
      const { connection, file, ref } = await writable(call, itemId);
      await answering(connection, () => trashOf(connection).put(connection, file, ref));
    },

    /** Takes an entry of the trash back where it was, under a free name. */
    async restore(call: ProviderCall, itemId: string) {
      const { connection, entry } = await entryOf(call, itemId);
      const folder = parentHref(entry.original);
      const there = await answering(connection, () => gateway.exists(connection, folder));
      if (!there) {
        throw new HTTPException(409, { message: 'Its folder is gone: restore it first.' });
      }
      const taken = (await children(connection, folder)).map((other) => other.name);
      const name = freeNameOf(nameOfHref(entry.original), taken, entry.file.folder);
      const href = childHref(folder, name, entry.file.folder);
      // Nextcloud names it back by itself; the bridge's folder is given the free name.
      await answering(connection, () => trashOf(connection).restore(connection, entry, href));
      return made(connection, refs.find(itemId)?.href ?? href);
    },

    /** Deletes for good, from the trash or from where it is. */
    async delete(call: ProviderCall, itemId: string): Promise<void> {
      const found = await item(call, itemId);
      const { connection, file } = found;
      sources.assertWritable(connection);
      if (isTrashedHref(connection, file.href)) {
        const { entry } = await entryOf(call, itemId);
        await answering(connection, () => trashOf(connection).remove(connection, entry));
        return;
      }
      await answering(connection, () => gateway.remove(connection, file.href));
      refs.remove(connection.id, file.href);
      const trash = trashOf(connection);
      // Nextcloud keeps what is deleted: "for good" empties that too.
      if (nextcloudOf(connection) && file.fileId) {
        const kept = (await answering(connection, () => trash.list(connection))).find(
          (entry) => entry.file.fileId === file.fileId,
        );
        if (kept) await answering(connection, () => trash.remove(connection, kept));
      }
    },

    isTrashed: isTrashedHref,

    /** Deletes a folder that holds nothing: whether it did. */
    async dropIfEmpty(call: ProviderCall, itemId: string): Promise<boolean> {
      const { connection, file } = await writable(call, itemId);
      if (!file.folder || (await children(connection, file.href)).length > 0) return false;
      await answering(connection, () => gateway.remove(connection, file.href));
      refs.remove(connection.id, file.href);
      return true;
    },

    /** The folders above an item, from the topmost down to its parent. */
    async ancestors(call: ProviderCall, itemId: string): Promise<{ id: string; name: string }[]> {
      const { connection, file } = await item(call, itemId);
      const home = homeOf(connection);
      const hrefs: string[] = [];
      for (
        let at = parentHref(file.href);
        at !== home && at.startsWith(home);
        at = parentHref(at)
      ) {
        hrefs.unshift(at);
      }
      const within = call.within ? refs.find(call.within.id) : undefined;
      const reached = within ? hrefs.filter((href) => href.startsWith(within.href)) : hrefs;
      const ids = refs.ensure(
        connection.id,
        reached.map((href) => ({ kind: 'file', href })),
      );
      return reached.map((href, index) => ({ id: ids[index]?.id ?? '', name: nameOfHref(href) }));
    },
  };

  /** An entry of the trash, by id. */
  async function entryOf(
    call: ProviderCall,
    itemId: string,
  ): Promise<{ connection: Connection; entry: TrashedFile }> {
    const { connection } = await item(call, itemId);
    sources.assertWritable(connection);
    const entry = (await answering(connection, () => trashOf(connection).list(connection))).find(
      (other) => other.ref.id === itemId,
    );
    if (!entry) {
      throw new HTTPException(409, { message: 'It isn’t an entry of the trash.' });
    }
    return { connection, entry };
  }
}

export type DavFileService = ReturnType<typeof createDavFileService>;
