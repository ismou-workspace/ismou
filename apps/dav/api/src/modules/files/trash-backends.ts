import type { DavConnection } from '../connections/dav-connection.repository';
import type { DavConnectionService } from '../connections/dav-connection.service';
import { DavFailure, isDavFailure } from '../connections/dav-errors';
import { numberOf, textOf } from '../connections/dav-props';
import type { DavRef, DavRefRepository } from '../refs/dav-ref.repository';
import {
  childHref,
  type DavFile,
  FILE_PROPS,
  nameOfHref,
  type Trashed,
  trashedSince,
} from './dav-file.mapper';
import type { DavTrashRepository } from './dav-trash.repository';
import { type FileGateway, FOLDER_TRASH, fileOfEntry, nextcloudOf } from './file.gateway';

/*
 * The trash of a connection: Nextcloud's own, or a folder the bridge keeps on a server that has
 * none. Either way an item keeps its id through it.
 */

export interface TrashedFile {
  file: DavFile;
  ref: DavRef;
  trashed: Trashed;
  /** Where it goes back to. */
  original: string;
}

export interface TrashBackend {
  list(connection: DavConnection): Promise<TrashedFile[]>;
  /** Moves a live item to the trash. */
  put(connection: DavConnection, file: DavFile, ref: DavRef): Promise<void>;
  /** Takes an entry back to `destination`. */
  restore(connection: DavConnection, entry: TrashedFile, destination: string): Promise<void>;
  /** Deletes an entry for good. */
  remove(
    connection: DavConnection,
    entry: Pick<TrashedFile, 'ref'> & {
      file: Pick<DavFile, 'href'>;
    },
  ): Promise<void>;
}

const TRASH_PROPS = [
  ...FILE_PROPS,
  'nc:trashbin-filename',
  'nc:trashbin-original-location',
  'nc:trashbin-deletion-time',
];

export function createServerTrash({
  gateway,
  refs,
  connections,
}: {
  gateway: FileGateway;
  refs: DavRefRepository;
  connections: DavConnectionService;
}): TrashBackend {
  const rootOf = (connection: DavConnection) => {
    const nextcloud = nextcloudOf(connection);
    if (!nextcloud) throw new DavFailure(404, 'No trash.');
    return `${nextcloud.base}/remote.php/dav/trashbin/${nextcloud.user}/`;
  };

  async function list(connection: DavConnection): Promise<TrashedFile[]> {
    const entries = await connections
      .client(connection)
      .propfind(`${rootOf(connection)}trash/`, TRASH_PROPS, '1');
    return entries.flatMap((entry) => {
      const location = textOf(entry.props.trashbinOriginalLocation);
      const deleted = numberOf(entry.props.trashbinDeletionTime);
      if (location === undefined || deleted === undefined) return [];
      const file = fileOfEntry(entry);
      const name = textOf(entry.props.trashbinFilename) ?? file.name;
      const original = location
        .split('/')
        .filter(Boolean)
        .reduce(
          (folder, segment, index, all) =>
            childHref(folder, segment, index < all.length - 1 || file.folder),
          connection.filesUrl as string,
        );
      // The same item as before it was trashed, when the bridge knew it.
      const known = file.fileId ? refs.findByServerId(connection.id, file.fileId) : undefined;
      if (known && known.href !== file.href) refs.move(connection.id, known.href, file.href);
      const [ref] = refs.ensure(connection.id, [
        { kind: 'file', href: file.href, serverId: file.fileId },
      ]);
      return ref
        ? [
            {
              file: { ...file, name },
              ref,
              trashed: trashedSince(new Date(deleted * 1000)),
              original,
            },
          ]
        : [];
    });
  }

  return {
    list,
    async put(connection, file) {
      await gateway.remove(connection, file.href);
      // Its ref follows it into the trash, found by its file id.
      await list(connection).catch(() => []);
    },
    async restore(connection, { file, original }) {
      const name = nameOfHref(file.href);
      await gateway.move(
        connection,
        file.href,
        `${rootOf(connection)}restore/${encodeURIComponent(name)}`,
      );
      refs.move(connection.id, file.href, original);
    },
    async remove(connection, { file }) {
      await gateway.remove(connection, file.href);
      refs.remove(connection.id, file.href);
    },
  };
}

export function createFolderTrash({
  gateway,
  refs,
  trash,
}: {
  gateway: FileGateway;
  refs: DavRefRepository;
  trash: DavTrashRepository;
}): TrashBackend {
  const holderOf = (connection: DavConnection, refId: string) =>
    `${connection.filesUrl}${FOLDER_TRASH}/${refId}/`;

  async function make(connection: DavConnection, url: string) {
    try {
      await gateway.makeFolder(connection, url);
    } catch (error) {
      // Already there.
      if (!isDavFailure(error, 405)) throw error;
    }
  }

  /** The folder of an entry, emptied and forgotten. */
  async function clear(connection: DavConnection, refId: string) {
    await gateway.remove(connection, holderOf(connection, refId)).catch((error: unknown) => {
      if (!isDavFailure(error, 404)) throw error;
    });
    trash.remove(refId);
  }

  return {
    async list(connection) {
      const entries: TrashedFile[] = [];
      for (const row of trash.list(connection.id)) {
        const ref = refs.find(row.refId);
        if (!ref) continue;
        const file = await gateway.stat(connection, ref.href).catch((error: unknown) => {
          if (isDavFailure(error, 404)) return undefined;
          throw error;
        });
        // Removed on the server: nothing to put back.
        if (!file) trash.remove(row.refId);
        else {
          entries.push({
            file,
            ref,
            trashed: trashedSince(row.trashedAt),
            original: row.originalHref,
          });
        }
      }
      return entries;
    },

    async put(connection, file, ref) {
      await make(connection, `${connection.filesUrl}${FOLDER_TRASH}/`);
      await make(connection, holderOf(connection, ref.id));
      const destination = childHref(holderOf(connection, ref.id), file.name, file.folder);
      await gateway.move(connection, file.href, destination);
      refs.move(connection.id, file.href, destination);
      trash.add({
        refId: ref.id,
        connectionId: connection.id,
        originalHref: file.href,
        trashedAt: new Date(),
      });
    },

    async restore(connection, { file, ref }, destination) {
      await gateway.move(connection, file.href, destination);
      refs.move(connection.id, file.href, destination);
      await clear(connection, ref.id);
    },

    async remove(connection, { file, ref }) {
      await clear(connection, ref.id);
      refs.remove(connection.id, file.href);
    },
  };
}
