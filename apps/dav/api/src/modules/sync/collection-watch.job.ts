import type { Logger } from '@ismou-workspace/server-kit';
import type { CollectionCache, CollectionRequest } from './collection-cache';

/*
 * Changes made elsewhere: the collections someone looked at lately are asked for their token
 * every minute, and what differs is reported to the core.
 */

const WATCHED_MS = 10 * 60 * 1000;
const EVERY_MS = 60 * 1000;

export interface Watched {
  /** The reading as it is made now; throws when the collection can't be asked. */
  request: () => CollectionRequest<unknown>;
  report: (changed: readonly string[]) => void;
}

export function createCollectionWatch({
  cache,
  logger,
}: {
  cache: CollectionCache;
  logger?: Logger | undefined;
}) {
  const watched = new Map<string, Watched & { askedAt: number }>();

  async function run(): Promise<void> {
    for (const [key, { askedAt, request, report }] of watched) {
      if (Date.now() - askedAt > WATCHED_MS) {
        watched.delete(key);
        continue;
      }
      try {
        const { changed } = await cache.get(request());
        if (changed.length > 0) report(changed);
      } catch (error) {
        // Out of reach, refused or gone: the next list says so.
        logger?.debug({ err: error }, 'A collection could not be watched');
      }
    }
  }

  return {
    /** Someone looked at it: it is watched for a while. */
    note(key: string, what: Watched) {
      watched.set(key, { ...what, askedAt: Date.now() });
    },

    run,

    start() {
      const timer = setInterval(() => void run(), EVERY_MS);
      timer.unref();
      return () => clearInterval(timer);
    },
  };
}

export type CollectionWatch = ReturnType<typeof createCollectionWatch>;
