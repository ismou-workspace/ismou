import type { Logger } from '@ismou-workspace/server-kit';
import type { DavConnectionRepository } from '../connections/dav-connection.repository';
import type { DavRefRepository } from '../refs/dav-ref.repository';
import { TRASH_DAYS } from './dav-file.mapper';
import type { DavTrashRepository } from './dav-trash.repository';
import type { TrashBackend } from './trash-backends';

/* What the bridge's own trash folders hold for thirty days is deleted, once a day. */

const EVERY_MS = 24 * 60 * 60 * 1000;

export interface TrashExpiryOptions {
  connections: DavConnectionRepository;
  trash: DavTrashRepository;
  refs: DavRefRepository;
  folderTrash: TrashBackend;
  logger?: Logger | undefined;
}

export function createTrashExpiry({
  connections,
  trash,
  refs,
  folderTrash,
  logger,
}: TrashExpiryOptions) {
  async function run(now = new Date()): Promise<void> {
    for (const row of trash.older(new Date(now.getTime() - TRASH_DAYS * 86_400_000))) {
      const connection = connections.find(row.accountId, row.connectionId);
      const ref = refs.find(row.refId);
      if (!connection?.writable || !connection.filesUrl || !ref) continue;
      try {
        await folderTrash.remove(connection, { ref, file: { href: ref.href } });
      } catch (error) {
        // Out of reach: the next day tries again.
        logger?.warn({ err: error }, 'A trashed item could not be deleted yet');
      }
    }
  }

  return {
    run,

    start() {
      const timer = setInterval(() => void run(), EVERY_MS);
      timer.unref();
      return () => clearInterval(timer);
    },
  };
}
